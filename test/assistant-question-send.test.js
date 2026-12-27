'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const actsModule = require('../operator-assistant-acts');
const { createActs } = actsModule;
const given = [];
actsModule.createActs = (deps) => { const acts = createActs(deps); given.push({ deps, acts }); return acts; };
const { createService } = require('../operator-assistant-service');
actsModule.createActs = createActs;
const { createReplies } = require('../operator-assistant-replies');
const { createTools, CATALOG } = require('../operator-assistant-tools');
const { ASK_ROW, asksAnyway, trialOf } = require('../operator-assistant-question');
const { appendDurable, readDurable } = require('../operator-assistant-oplog');
const records = require('../scripts/clodex-records');

const NOW = Date.parse('2026-12-18T12:05:00.000Z');
const HOUR = 60 * 60 * 1000;
const TEXT = (id) => `What is the current state of ${id}, and what is it waiting on?`;
const REPLY = (id) => `${TEXT(id)}\nThis question was put to the lead under the Assistant's own name. Its answer is not read in this turn: tell the operator that the lead was asked and answer from what you read; do not put it again.`;
const VERBS = ['board', 'request_status', 'message_lead', 'message_seat', 'answer_permission', 'ask_lead'];

function rig({ mode = 'on', teams = ['a', 'b', 'c'], dir = path.join(mkTmpRoot('askq-'), 'log'), deliver = null, send: sendOver = {}, over = {}, sentence = 'where does it stand?', trial = null } = {}) {
  const w = { dir, mode, clock: NOW, sent: [], asOperator: [], watched: [], anchors: [], lead: { state: 'ready', idleMs: 0 }, born: 5, leadName: null, owned: true, refs: 0, sentence };
  const send = {
    teams,
    deliver: (seat, text, opts) => { w.sent.push([seat, text, opts.ref, opts.born]); return deliver ? deliver(opts, w) : (opts.onWrite && opts.onWrite('injected'), { ok: true, status: 'delivered' }); },
    bornOf: () => w.born, leadNow: () => { if (w.lead instanceof Error) throw w.lead; return w.lead; },
    ...sendOver,
  };
  const make = () => createActs({
    dir, mode: () => w.mode, now: () => w.clock, mintRef: () => `as-reference-${++w.refs}`,
    resolveLead: async (t) => `lead-${t}`,
    ticketOf: async ({ id }) => { if (w.onTicket) w.onTicket(); return { id, state: 'open', events: [] }; },
    sourceOf: (t) => `src-${t}`, revalidate: () => w.owned, onSent: (job, to, sent, verb) => w.anchors.push([to.team, sent, verb]),
    deliverAsOperator: (...a) => { w.asOperator.push(a); return { ok: true, status: 'delivered' }; },
    watch: { sent: ({ job, ...x }) => w.watched.push(x), written: (op) => w.watched.push(['written', op]), parked: (op) => w.watched.push(['parked', op]) },
    ownQuestion: trial || { answerOf: null, openBoard: async () => [], priorTurn: async (t, turn) => `e-${Number(turn.slice(2)) - 1}`, leadOf: (t) => w.leadName || `lead-${t}`, send },
    ...over,
  });
  let acts = make();
  let generation = 0;
  let job = null;
  const tools = createTools({ ports: { local: {} }, jobOf: () => job, acts: { run: (x) => acts.run(x) }, now: () => NOW, catalog: [...CATALOG, ASK_ROW], awaitReply: () => { throw new Error('this turn waited'); } });
  w.ask = (args, more = {}) => {
    generation += 1;
    const team = more.team || 'a';
    job = { id: `j${generation}`, kind: 'operator', state: 'running', generation, thread: 'a', seedOf: 'a', calls: [], trigger: `e-${generation}`, replyTo: `e-${generation}`, sentence: more.sentence || w.sentence, mandate: { node: '', team, teams: [team], peers: more.peers || [], verbs: VERBS } };
    return tools.handle({ generation }, { tool: 'ask_lead', args: typeof args === 'string' ? { type: 'state', ticket: args } : args });
  };
  w.restart = () => { acts = make(); return w; };
  w.acts = () => acts;
  w.log = () => readDurable(dir);
  w.claims = () => w.log().filter((e) => e.state === 'pending');
  w.gates = () => fs.existsSync(dir) ? w.log().filter((e) => e.gate).map((e) => [e.verb, e.gate]) : [];
  return w;
}

test('a question to an enrolled team is claimed in the log, then delivered once under its own sender, and the turn does not wait', async () => {
  const w = rig();
  let atDelivery = null;
  const r = rig({ deliver: () => { atDelivery = r.log().map((e) => [e.state, e.ref]); return { ok: true, status: 'delivered' }; } });
  await r.ask('t1');
  assert.deepStrictEqual(atDelivery, [['pending', 'as-reference-1']]);
  assert.deepStrictEqual(await w.ask('t1'), { ok: true, status: 'asked', reply: REPLY('t1') });
  assert.deepStrictEqual([w.sent, w.asOperator], [[['lead-a', TEXT('t1'), 'as-reference-1', 5]], []]);
  const [{ op, key, ...claim }, { op: patched, ...outcome }, ...more] = w.log();
  assert.match(op, /^[0-9a-f]{32}$/);
  assert.match(key, /^[0-9a-f]{32}$/);
  assert.strictEqual(patched, op);
  assert.deepStrictEqual([claim, outcome, more], [{
    at: '2026-12-18T12:05:00.000Z', kind: 'act', state: 'pending', ref: 'as-reference-1', verb: 'ask_lead', type: 'state', subjectKind: 'ticket', job: 'j1',
    mandate: { node: '', team: 'a', verbs: VERBS }, trigger: 'e-1', to: { node: '', team: 'a', seat: 'lead-a', source: 'src-a' }, payload: TEXT('t1'), channel: 'assistant',
    afterNote: false, disposition: 'on', thread: 'a', turn: 'e-1', try: 1, subject: { kind: 'ticket', ticket: 't1' }, span: null, version: 'open#0',
  }, { at: '2026-12-18T12:05:00.000Z', kind: 'act', state: 'delivered' }, []]);
  assert.deepStrictEqual(w.watched, [{ op, ref: 'as-reference-1', verb: 'ask_lead', to: { node: '', team: 'a', seat: 'lead-a', source: 'src-a' }, born: 5, payload: TEXT('t1'), written: true, parked: false }]);
  assert.deepStrictEqual(w.anchors, [['a', true, 'ask_lead']]);
});

test('a question parked behind a running turn is recorded as queued and answers the same', async () => {
  let write = null;
  const w = rig({ deliver: (opts) => { write = opts.onWrite; write('parked'); return { ok: true, status: 'queued' }; } });
  assert.deepStrictEqual(await w.ask('t1'), { ok: true, status: 'asked', reply: REPLY('t1') });
  assert.deepStrictEqual([w.log().map((e) => e.state), w.watched[0].written, w.watched[0].parked], [['pending', 'queued'], false, true]);
  write('injected');
  assert.deepStrictEqual(w.watched[1], ['written', w.log()[0].op]);
});

const NOT_ASKED = 'nothing was asked; answer from what you read';
test('a team that is not enrolled and a lead that cannot take a question are refused, each with its word, and nothing is sent', async () => {
  for (const [label, status, words, set] of [
    ['not enrolled', 'not-enrolled', `this team's lead is not asked by the Assistant; ${NOT_ASKED}`, (w) => { w.team = 'z'; }],
    ['gone', 'lead gone', `the lead of this team is not running; ${NOT_ASKED}`, (w) => { w.lead = { state: 'gone', idleMs: null }; }],
    ['archived', 'lead archived', `the lead of this team is archived; ${NOT_ASKED}`, (w) => { w.lead = { state: 'archived', idleMs: null }; }],
    ['replaced under the same name', 'lead replaced', `the lead of this team was replaced a moment ago; ${NOT_ASKED}`, (w) => { w.onTicket = () => { w.born = 6; }; }],
    ['another seat leads', 'lead replaced', `the lead of this team was replaced a moment ago; ${NOT_ASKED}`, (w) => { w.leadName = 'lead-new'; }],
    ['held', 'lead held', `the lead of this team is stopped at a dialog that waits for the operator; ${NOT_ASKED}`, (w) => { w.lead = { state: 'held', idleMs: null }; }],
    ['stopping', 'lead stopping', `the lead of this team is stopping; ${NOT_ASKED}`, (w) => { w.lead = { state: 'stopping', idleMs: null }; }],
    ['compacting', 'lead compacting', `the lead of this team is compacting its context; ${NOT_ASKED}`, (w) => { w.lead = { state: 'compacting', idleMs: null }; }],
    ['restarting', 'lead restarting', `the lead of this team is restarting or clearing its context; ${NOT_ASKED}`, (w) => { w.lead = { state: 'restarting', idleMs: null }; }],
    ['idle', 'lead idle', 'the lead has been idle for 61 minutes; nothing was asked; say so and offer to ask; the operator can answer "ask anyway"', (w) => { w.lead = { state: 'ready', idleMs: 61 * 60000 }; }],
    ['state not readable', 'cannot ask', `this Clodex cannot reach the lead or read its state; ${NOT_ASKED}`, (w) => { w.lead = new Error('x'); }],
    ['state not known', 'cannot ask', `this Clodex cannot reach the lead or read its state; ${NOT_ASKED}`, (w) => { w.lead = { state: 'odd', idleMs: 0 }; }],
  ]) {
    const w = rig();
    set(w);
    assert.deepStrictEqual(await w.ask('t1', { team: w.team }), { ok: false, status, error: `ask_lead refused (${status}): ${words}.` }, label);
    assert.deepStrictEqual([w.gates(), w.claims(), w.sent, w.asOperator, w.watched], [[['ask_lead', status]], [], [], [], []], label);
  }
  for (const missing of ['deliver', 'bornOf', 'leadNow']) {
    const w = rig({ send: { [missing]: null } });
    assert.strictEqual((await w.ask('t1')).status, 'cannot ask', missing);
    assert.deepStrictEqual([w.claims(), w.sent], [[], []], missing);
  }
  const edge = rig();
  edge.lead = { state: 'ready', idleMs: HOUR };
  assert.strictEqual((await edge.ask('t1')).status, 'asked', 'exactly an hour is not longer than an hour');
});

test('asksAnyway: the literal table', () => {
  for (const [said, want] of [
    ['ask anyway', true],
    ['ask the lead anyway', true],
    ['wake the lead', true],
    ['Yes, ask him anyway.', true],
    ['It can wait. Please wake up the lead and ask.', true],
    ['@a ask anyway', true],
    ["don't ask anyway", false],
    ['did you ask the lead anyway?', false],
    ['Never wake the lead.', false],
    ['wake the lead page', false],
    ['he said "ask anyway"', false],
    ['ask the lead', false],
    ['ask hand-a anyway', false],
  ]) assert.strictEqual(asksAnyway(said), want, said);
  assert.strictEqual(asksAnyway(null), false);
});

const cold = (w) => { w.lead = { state: 'ready', idleMs: 5 * HOUR }; return w; };

test('"ask anyway" lifts the idle refusal, also for words of the message before, and also after a restart', async () => {
  assert.strictEqual((await cold(rig()).ask('t1')).status, 'lead idle', 'ENTER: the lead is cold');
  assert.strictEqual((await cold(rig()).ask('t1', { sentence: 'ask anyway' })).status, 'asked');
  for (const restart of [false, true]) {
    const w = cold(rig());
    assert.strictEqual((await w.ask({ type: 'state', subject: 'login page' }, { sentence: 'where is the login page?' })).status, 'lead idle');
    if (restart) w.restart();
    assert.strictEqual((await w.ask({ same: true }, { sentence: 'ask the lead anyway' })).status, 'asked', String(restart));
    assert.deepStrictEqual(w.sent.map((s) => s[1]), [TEXT('"login page"')]);
  }
});

test('"ask anyway" does not lift a ban', async () => {
  const w = cold(rig());
  assert.strictEqual((await w.ask('t1', { sentence: "Ask anyway. No, don't ask the lead." })).status, 'invalid');
  assert.deepStrictEqual(w.sent, []);
});

test('"ask anyway" does not lift the daily limit', async () => {
  const w = cold(rig());
  for (let i = 1; i <= 6; i += 1) assert.strictEqual((await w.ask(`t${i}`, { sentence: 'ask anyway' })).status, 'asked');
  assert.strictEqual((await w.ask('t7', { sentence: 'ask anyway' })).status, 'daily-limit');
  assert.strictEqual(w.sent.length, 6);
});

test('"ask anyway" does not lift enrolment', async () => {
  const w = cold(rig({ teams: ['b'] }));
  assert.strictEqual((await w.ask('t1', { sentence: 'ask anyway' })).status, 'not-enrolled');
  assert.deepStrictEqual(w.sent, []);
});

test('"ask anyway" does not lift acting off, which the stop file gives', async () => {
  const stopFile = path.join(mkTmpRoot('askq-stop-'), 'stop');
  const w = cold(rig({ over: { mode: actsModule.fileMode({ acting: 'on', stopFile }) } }));
  assert.strictEqual((await w.ask('t1', { sentence: 'ask anyway' })).status, 'asked', 'ENTER: it is on without the file');
  fs.writeFileSync(stopFile, '');
  assert.strictEqual((await w.ask('t2', { sentence: 'ask anyway' })).status, 'acting is off');
  assert.strictEqual(w.sent.length, 1);
});

test('"ask anyway" does not lift a held lead', async () => {
  const w = rig();
  w.lead = { state: 'held', idleMs: null };
  assert.strictEqual((await w.ask('t1', { sentence: 'ask anyway' })).status, 'lead held');
  assert.deepStrictEqual(w.sent, []);
});

test('"ask anyway" does not reach a team on another machine', async () => {
  const w = cold(rig({ teams: ['a', 'far'] }));
  const r = await w.ask({ type: 'state', ticket: 't1', team: 'far' }, { sentence: 'ask anyway', peers: [{ peer: 'murmur', team: 'far', node: 'p1', key: 'k' }] });
  assert.deepStrictEqual(r, { ok: false, status: 'not your team', error: 'ask_lead refused (not your team): ask_lead reaches only the lead of a team on this machine; nothing was asked.' });
  assert.deepStrictEqual(w.sent, []);
});

test('the seventh question of a team in 24 hours is refused, also after a restart, and is free again when the first is a day old', async () => {
  const w = rig();
  for (let i = 1; i <= 6; i += 1) assert.strictEqual((await w.ask(`t${i}`)).status, 'asked');
  const over = await w.ask('t7');
  assert.deepStrictEqual(over, { ok: false, status: 'daily-limit', error: `ask_lead refused (daily-limit): the Assistant already put 6 questions to the lead of this team in the last 24 hours, which is the limit; ${NOT_ASKED}.` });
  assert.strictEqual((await w.restart().ask('t7')).status, 'daily-limit');
  assert.strictEqual((await w.ask('t7', { team: 'b' })).status, 'asked', 'another team has its own count');
  w.clock = NOW + 24 * HOUR - 1;
  assert.strictEqual((await w.ask('t8')).status, 'daily-limit');
  w.clock = NOW + 24 * HOUR;
  assert.strictEqual((await w.ask('t8')).status, 'asked');
  assert.deepStrictEqual([w.gates(), w.sent.length], [Array(3).fill(['ask_lead', 'daily-limit']), 8]);
});

test('the thirteenth question of a day is refused, also after a restart; a refused call is not counted', async () => {
  const w = rig();
  let n = 0;
  for (const team of ['a', 'b', 'c']) for (let i = 0; i < 4; i += 1) assert.strictEqual((await w.ask(`t${n += 1}`, { team })).status, 'asked');
  const want = `ask_lead refused (daily-limit): the Assistant already put 12 questions to leads in the last 24 hours, which is the limit; ${NOT_ASKED}.`;
  assert.strictEqual((await w.ask('t13')).error, want);
  assert.strictEqual((await w.restart().ask('t13', { team: 'b' })).error, want);
  const r = rig();
  r.lead = { state: 'held', idleMs: null };
  for (let i = 1; i <= 7; i += 1) assert.strictEqual((await r.ask(`t${i}`)).status, 'lead held');
  r.lead = { state: 'ready', idleMs: 0 };
  assert.strictEqual((await r.ask('t1')).status, 'asked');
});

test('a claim still pending at start is not sent again, counts in the budget and holds the same question back until the operator asks again', async () => {
  const first = rig();
  await first.ask('t1');
  const [claim] = first.log();
  const w = rig();
  for (let i = 0; i < 6; i += 1) appendDurable(w.dir, { ...claim, op: `${i}`.repeat(32), key: i ? `${i}`.repeat(32) : claim.key }, NOW - i);
  w.restart();
  assert.deepStrictEqual(w.acts().claims().map((c) => c.state), Array(6).fill('unknown'));
  assert.strictEqual((await w.ask('t2')).status, 'daily-limit');
  w.clock = NOW + 23 * HOUR;
  const r = await w.ask('t1');
  assert.deepStrictEqual([r.status, r.error], ['waiting', `ask_lead refused (waiting): the same question was already put down at 2026-12-18T12:05:00.000Z, 1380 minutes ago, and it is not known whether it reached the lead; it was not put again; answer from what you read.`]);
  assert.deepStrictEqual(w.sent, []);
  w.clock = NOW + 25 * HOUR;
  assert.strictEqual((await w.ask('t1')).status, 'waiting');
  assert.strictEqual((await w.ask('t1', { sentence: 'ask again' })).status, 'asked');
  assert.strictEqual(new Set(w.claims().map((c) => c.op)).size, 7, 'the new claim has an operation of its own');
});

test('a question delivered and not answered waits 30 minutes and is put three times in all, also over a restart', async () => {
  const w = rig();
  const got = [];
  for (const min of [0, 29, 30, 60, 90, 1000]) {
    w.clock = NOW + min * 60000;
    got.push((await w.restart().ask('t1')).status);
  }
  assert.deepStrictEqual([got, w.claims().map((c) => c.try)], [['asked', 'waiting', 'asked', 'asked', 'waiting', 'waiting'], [1, 2, 3]]);
  assert.strictEqual(new Set(w.claims().map((c) => c.op)).size, 3);
});

test('a question put down only in a dry run does not hold back the first one that is sent', async () => {
  const w = rig({ mode: 'dry' });
  assert.deepStrictEqual(await w.ask('t1'), { ok: true, status: 'would', reply: `trial: nothing was sent; it would have gone to lead-a on team a\n${TEXT('t1')}` });
  assert.deepStrictEqual([w.log().map((e) => [e.state, e.disposition]), w.sent], [[['would', 'trial']], []]);
  w.mode = 'on';
  assert.strictEqual((await w.restart().ask('t1')).status, 'asked');
  w.mode = 'dry';
  assert.strictEqual((await w.restart().ask('t2')).status, 'would');
  w.clock = NOW + 40 * 60000;
  assert.strictEqual((await w.ask('t1')).status, 'would', 'ENTER: a dry run of a question already sent');
  w.mode = 'on';
  assert.deepStrictEqual([(await w.ask('t1')).status, w.claims().map((c) => c.try)], ['asked', [1, 2]], 'the dry run did not take the place of the sent one');
});

test('when the log cannot be written nothing is sent and nothing is counted', async () => {
  let broken = true;
  const dir = path.join(mkTmpRoot('askq-log-'), 'log');
  const w = rig({ dir, over: { append: (e, at) => { if (broken) throw new Error('disk'); return appendDurable(dir, e, at); } } });
  for (let i = 0; i < 7; i += 1) assert.strictEqual((await w.ask('t1')).status, 'log unavailable');
  assert.deepStrictEqual([w.sent, w.watched], [[], []]);
  broken = false;
  assert.strictEqual((await w.ask('t1')).status, 'asked');
});

test('a claim whose second check fails is patched as not dispatched and nothing is sent', async () => {
  const dir = path.join(mkTmpRoot('askq-second-'), 'log');
  const w = rig({ dir, over: { append: (e, at) => { if (e.state === 'pending') w.mode = 'off'; return appendDurable(dir, e, at); } } });
  assert.strictEqual((await w.ask('t1')).status, 'acting is off');
  assert.deepStrictEqual([w.log().map((e) => [e.state, e.code]), w.sent], [[['pending', undefined], ['refused', 'not-dispatched']], []]);
});

test('a refusal by the sender is patched with its word, still counts in the budget, and only one with an unknown outcome holds the question back', async () => {
  for (const [code, next] of [['held', 'asked'], ['replaced', 'asked'], ['delivery', 'waiting']]) {
    let refused = true;
    const w = rig({ deliver: () => (refused ? { ok: false, code } : { ok: true, status: 'delivered' }) });
    assert.deepStrictEqual([(await w.ask('t1')).status, w.log().map((e) => [e.state, e.code]), w.watched], [`refused (${code})`, [['pending', undefined], ['refused', code]], []], code);
    refused = false;
    assert.strictEqual((await w.restart().ask('t1')).status, next, code);
    refused = true;
    for (let i = w.claims().length; i < 6; i += 1) await w.ask(`t${i + 10}`);
    assert.strictEqual((await w.ask('t99')).status, 'daily-limit', code);
  }
});

test('the forms of the option without send deliver nothing under any switch position, and no form calls the operator\'s delivery', async () => {
  assert.deepStrictEqual([trialOf({ ownQuestion: true }), trialOf({ ownQuestion: { teams: ['a'] } }), trialOf({ ownQuestion: { send: 'yes', teams: ['a'] } })], Array(3).fill({ answerOf: null }));
  assert.deepStrictEqual([trialOf({ ownQuestion: { send: true, teams: ['a', '', 3] } }), trialOf({ ownQuestion: { send: true } })], [{ answerOf: null, teams: ['a'] }, { answerOf: null, teams: [] }]);
  for (const mode of ['on', 'dry', 'off']) {
    const old = rig({ mode, trial: { answerOf: null, openBoard: async () => [], priorTurn: null } });
    assert.strictEqual((await old.ask('t1')).status, mode === 'off' ? 'acting is off' : 'would');
    const w = rig({ mode });
    assert.strictEqual((await w.ask('t1')).status, { on: 'asked', dry: 'would', off: 'acting is off' }[mode]);
    assert.deepStrictEqual([old.sent, old.asOperator, w.sent.length, w.asOperator], [[], [], mode === 'on' ? 1 : 0, []], mode);
  }
});

test('the reply watch finds an own question by its ref and the seat\'s stamp, beside a message to the same lead', async () => {
  const home = mkTmpRoot('askq-watch-');
  const file = path.join(home, 'lead-a.jsonl');
  const line = (ref) => `${JSON.stringify({ type: 'user', message: { content: `[agent:from operator-assistant] (ref ${ref}; a question` } })}\n`;
  fs.writeFileSync(file, 'x\n');
  let born = 5;
  const late = [];
  const watch = createReplies({
    home, now: () => NOW, cursorOf: () => ({ file, bytes: fs.statSync(file).size }), seatState: () => 'idle', readAfter: async (seat, c) => `read from ${c.bytes}`,
    bornOf: () => born, onLate: (p) => late.push([p.op, p.reply]), every: () => 1, stopEvery() {},
  });
  try {
    const base = { team: 'a', seat: 'lead-a', thread: 'a', written: true };
    watch.register({ ...base, op: 'said', ref: 'as-said-0001', verb: 'message_lead', question: 'The page is blue.' });
    watch.register({ ...base, op: 'own', ref: 'as-own-00001', verb: 'ask_lead', born: 5, question: TEXT('t1') });
    assert.deepStrictEqual(watch.pending().map((p) => p.op), ['said', 'own'], 'neither supersedes the other');
    watch.register({ ...base, op: 'said2', ref: 'as-said-0002', verb: 'message_lead', question: 'The page is red.' });
    assert.deepStrictEqual(watch.pending().map((p) => p.op), ['own', 'said2']);
    await watch.seatActivity('lead-a', 'idle', true);
    assert.deepStrictEqual(late.map((l) => l[0]), ['said2'], 'its line is not in the transcript yet');
    const at = fs.statSync(file).size;
    fs.appendFileSync(file, line('as-own-00001'));
    born = 6;
    await watch.seatActivity('lead-a', 'idle', true);
    assert.strictEqual(late.length, 1, 'another seat of the same name');
    born = 5;
    await watch.seatActivity('lead-a', 'idle', true);
    assert.deepStrictEqual(late[1], ['own', `read from ${at}`]);
  } finally {
    watch.dispose();
  }
});

const RECORD = 'id: a-20261201-aaaa\nscope: a\nnode: murmur\nwriter: lead-a\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it.\n';

async function throughService(trial, steps, { over = {}, says = null, before = null } = {}) {
  const root = mkTmpRoot('askq-svc-');
  const home = path.join(root, 'h');
  for (const d of [home, path.join(root, 'acct'), path.join(root, 'rec', 'a', 'records')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(root, 'rec', 'a', 'records', 'a-20261201-aaaa.md'), RECORD);
  fs.writeFileSync(path.join(root, 'acct', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-ant-api03-FAKE-question-send' } }));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ v: 1, enabled: true, acting: 'on' }));
  const w = { sent: [], asOperator: [], got: [] };
  const T1 = { id: 't1', state: 'open', spec: 'A made-up title', events: [] };
  let call = null;
  const proc = () => ({
    async setMessages() {}, incarnation: () => 'i', status: () => ({ proc: 'idle', needs: null, pid: null }), async stop() { return true; }, async abort() { return true; },
    async turn() { const s = steps.shift(); if (s) w.got.push(await call({ tool: s[0], args: s[1] }, { extend() {} })); return { text: 'Done.\n\nclaims: 1 answered', isError: false, costUsd: 0.01, ms: 5, usage: {}, numRequests: 1 }; },
  });
  const from = given.length;
  const svc = createService({
    home, accountDir: path.join(root, 'acct'), bin: '/nonexistent/clodent', recordsRoot: path.join(root, 'rec'), records, routerOptions: { ask: null }, now: () => new Date(NOW),
    ports: { local: { board: async () => [T1], ticket: async () => T1, seatTeam: () => null, seatOutput: async () => [] } },
    deliverAsOperator: (...a) => { w.asOperator.push(a); return { ok: true, status: 'delivered' }; },
    deliverQuestion: (seat, text, opts) => { w.sent.push([seat, text, opts.born]); opts.onWrite('injected'); return { ok: true, status: 'delivered' }; },
    leadNow: () => ({ state: 'ready', idleMs: 0 }), seatBorn: () => 5,
    resolveLead: async () => 'lead-a', leadOf: () => 'lead-a', ticketOf: async () => T1, hasTeam: (t) => t === 'a',
    seatCursor: () => ({ file: '/nonexistent/lead-a.jsonl', bytes: 0 }), seatState: () => 'idle', replyOptions: { setTimer: (fn) => { setImmediate(fn); return 1; }, clearTimer() {}, every: () => 1, stopEvery() {} },
    createChannel: async ({ handle }) => { call = handle; return { env: {}, stop() {} }; },
    createSupervisor: (o) => {
      const members = new Map();
      const member = (name) => { if (!members.has(name)) { const h = proc(); h.setMessages = async () => { await o.channelEnv(name, 'i'); }; members.set(name, h); } return members.get(name); };
      const worker = proc();
      return { reapOrphan() {}, dispose() {}, status: () => ({ worker: { proc: 'up', needs: null } }), procs: { worker }, member, members: () => ({}), handle: (name) => (name === 'worker' ? worker : members.get(name) || null) };
    },
    trial, ...over,
  });
  try {
    if (before) await before(svc);
    for (const text of says || Array(steps.length).fill('@a where is t1?')) await svc.send({ text });
    w.pending = JSON.parse(fs.existsSync(path.join(home, 'replies.json')) ? fs.readFileSync(path.join(home, 'replies.json'), 'utf8') : '{"pending":[]}').pending;
    [w.built] = given.slice(from);
  } finally {
    svc.dispose();
  }
  return w;
}

test('through the service the send form asks the lead and registers its watch; no other verb is given the new sender', async () => {
  const w = await throughService({ ownQuestion: { send: true, teams: ['a'] } }, [['ask_lead', { type: 'state', ticket: 't1' }]]);
  assert.deepStrictEqual(w.got, [{ ok: true, status: 'asked', reply: REPLY('t1') }]);
  assert.deepStrictEqual([w.sent, w.asOperator], [[['lead-a', TEXT('t1'), 5]], []]);
  assert.deepStrictEqual(w.pending.map((p) => [p.verb, p.seat, p.born, p.found]), [['ask_lead', 'lead-a', 5, false]]);
  const { deps, acts } = w.built;
  assert.deepStrictEqual(Object.keys(deps).sort(), [
    'answerPermission', 'append', 'deliverAsOperator', 'dir', 'log', 'mode', 'note', 'now', 'onSent', 'ownQuestion', 'peerLink', 'peerSources', 'peerWatch', 'permits', 'resolveLead', 'revalidate', 'secretIn', 'sourceOf', 'ticketOf', 'ticketTeam', 'waitingFor', 'watch', 'writeMode',
  ]);
  assert.deepStrictEqual([Object.keys(deps.ownQuestion).sort(), Object.keys(deps.ownQuestion.send).sort(), deps.ownQuestion.send.teams], [['answerOf', 'leadOf', 'openBoard', 'priorTurn', 'send'], ['bornOf', 'deliver', 'leadNow', 'teams'], ['a']]);
  const job = { id: 'j', kind: 'operator', state: 'running', generation: 1, thread: 'a', seedOf: 'a', sentence: 'tell hand-a hi', address: { ok: true, to: { node: '', team: 'a', seat: 'hand-a', source: 'src-a', born: 5 } }, mandate: { node: '', team: 'a', teams: ['a'], peers: [], verbs: VERBS } };
  assert.deepStrictEqual(await acts.run({ job, generation: 1, verb: 'message_seat', args: { seat: 'hand-a', text: 'hi' } }), { ok: false, status: 'unavailable', error: 'messages to a seat are not available here; nothing was sent' });
  assert.strictEqual(w.sent.length, 1);
});

test('through the service the old forms of the option hand the act gate no sender for a question', async () => {
  for (const ownQuestion of [true, { answerOf: () => null }]) {
    const w = await throughService({ ownQuestion }, [['ask_lead', { type: 'state', ticket: 't1' }]]);
    assert.deepStrictEqual([w.got[0].status, w.sent, Object.keys(w.built.deps.ownQuestion).sort()], ['would', [], ['answerOf', 'leadOf', 'openBoard', 'priorTurn']]);
  }
});

test('through the service a question of its own does not change where the operator\'s next message goes', async () => {
  const LEADS = { a: 'lead-a', b: 'lead-b' };
  const over = { hasTeam: (t) => t in LEADS, listTeams: () => ['a', 'b'], teamStamp: () => 7, leadOf: (t) => LEADS[t], resolveLead: async (t) => LEADS[t] };
  const before = async (svc) => { assert.strictEqual((await svc.membersApply({ rev: 0, change: { kind: 'add-source', id: 'a', team: 'b' } })).ok, true); };
  const w = await throughService({ ownQuestion: { send: true, teams: ['b'] } }, [['message_lead', { text: 'The page is blue.' }], ['ask_lead', { type: 'state', ticket: 't1' }], ['message_lead', { text: 'The page is red.' }]], {
    over, before, says: ['@a tell the lead of a that the page is blue', '@a where is t1 of b?', '@a tell the lead that the page is red'],
  });
  assert.deepStrictEqual(w.got.map((r) => r.status), ['delivered', 'asked', 'delivered']);
  assert.deepStrictEqual([w.sent.map((s) => s[0]), w.asOperator.map((s) => s[0])], [['lead-b'], ['lead-a', 'lead-a']]);
});
