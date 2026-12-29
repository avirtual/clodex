'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const pathReal = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const {
  SHADOW_LOCAL, shadowLoop, BOX_DEF, boxRemote, GATE_ON, boxLoop, provenanceLoop, GATE_HOLD, undecided, heldNotes,
  remeasureLoop,
} = require('./helpers/ticket-loop-verify-fixture');

function flightClient(state, { cancel = null } = {}) {
  const t = { cancels: [], rows: [], ids: [], states: [], waiters: [] };
  t.client = {
    run: (o) => {
      const jobId = `job-${t.ids.length + 1}`;
      t.ids.push(jobId);
      for (const w of t.waiters.filter(([n]) => t.ids.length >= n)) w[1]();
      o.onJob({ jobId, attempt: 1 });
      o.onSubmitted({ jobId, attempt: 1 });
      o.onState(state);
      t.states.push(o.shouldStop());
      return new Promise(() => {});
    },
    cancel: cancel || (async (peer, id, wire) => { t.cancels.push([peer, id, wire]); return { ok: true }; }),
    decided: (row) => { t.rows.push(row); },
  };
  t.submitted = (n) => (t.ids.length >= n ? Promise.resolve() : new Promise((r) => t.waiters.push([n, r])));
  return t;
}

function flightLoop(testRunner) {
  const holder = { f: null };
  const b = boxLoop(null, { extraDeps: {
    boxDecideTimers: { setTimeout: () => null, clearTimeout: () => {} },
    setTeamTestRunner: (name, patch) => ({ ...holder.f.team, testRunner: patch === null ? undefined : { ...holder.f.team.testRunner, ...patch } }),
    parkTeamTestRunner: () => ({ parked: true, already: false, rowKnown: true, team: { ...holder.f.team, testRunner: undefined, runnerParked: { gen: '00000001', peer: 'runner-1', wire: 'push', at: '2026-01-01T00:00:00.000Z', keys: ['peer', 'gate'], unknown: 0 } } }),
  } });
  holder.f = b.f;
  b.f.team.testRunner = testRunner;
  b.f.team.dir = mkTmpRoot('clodex-box-team-');
  require('../team-box').writeBox(b.f.team.dir, BOX_DEF);
  const loops = [];
  const loop = b.f.m._runTicketLoop;
  b.f.m._runTicketLoop = function (...args) { const r = loop.apply(this, args); loops.push(r); return r; };
  const seed = (over = {}) => b.f.tstore.save(b.f.team.root, [{ ...b.f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand', ...over }]);
  const intent = (sub, body = 'redo it') => ({ type: 'task', sub, id: 't1', who: null, body });
  return { b, f: b.f, loops, seed, intent };
}

const REJECT_ROWS = [
  ['queued', 'fallback:home', GATE_ON],
  ['running', 'fallback:home', GATE_ON],
  ['queued', 'fallback:hold', GATE_HOLD],
  ['running', 'fallback:hold', GATE_HOLD],
];

for (const [state, fb, testRunner] of REJECT_ROWS) {
  test(`t2402: a reject while the verify box job is ${state} (${fb}) cancels job-1 once, runs no home suite, stamps no hold and writes no box row`, async () => {
    const l = flightLoop(testRunner);
    const c = flightClient(state);
    l.b.holder.client = c.client;
    l.seed({ boxRetry: { attempts: 1, nextAt: 0, lastEndedAt: 0, inFlight: true } });
    const run = l.f.m._runTicketLoop(l.f.team, 't1');
    await c.submitted(1);
    assert.deepStrictEqual(c.ids, ['job-1'], 'ENTER: the box job was submitted');
    l.f.m._taskReject(l.f.seat('lead'), l.f.team, l.intent('reject'), () => {});
    await run;
    const t = l.f.one();
    assert.deepStrictEqual(c.cancels, [['p1', 'job-1', 'push']]);
    assert.deepStrictEqual(l.b.events, [], 'no home suite');
    assert.deepStrictEqual([t.state, t.verifyHold, t.boxRetry], ['open', undefined, undefined]);
    assert.deepStrictEqual(c.rows, [], 'no box decision row');
    assert.strictEqual(l.f.created.length, 0, 'no reviewer');
    assert.strictEqual(l.f.m._boxFlights.size, 0);
  });
}

test('t2402: task cancel on a ticket at verify is refused, so it sends no cancel and the box job stays in flight', async () => {
  const l = flightLoop(GATE_HOLD);
  const c = flightClient('queued');
  l.b.holder.client = c.client;
  l.seed();
  const run = l.f.m._runTicketLoop(l.f.team, 't1');
  await c.submitted(1);
  const replies = [];
  l.f.m._taskCancel(l.f.seat('lead'), l.f.team, l.intent('cancel', 'not needed'), (m) => replies.push(m));
  assert.match(replies[0], /^error: ticket t1 is done, not open — cannot cancel/);
  assert.deepStrictEqual(c.cancels, []);
  assert.strictEqual(l.f.m._boxFlights.size, 1);
  l.f.m._cancelBoxRuns(l.f.team, 'runner-off');
  await run;
  assert.deepStrictEqual(c.cancels, [['p1', 'job-1', 'push']]);
});

test('t2402: a new task done on the next round cancels the old round\'s queued job-1 and submits its own job-2', async () => {
  const l = flightLoop(GATE_HOLD);
  const c = flightClient('queued');
  l.b.holder.client = c.client;
  l.seed();
  const first = l.f.m._runTicketLoop(l.f.team, 't1');
  await c.submitted(1);
  const t = l.f.one();
  delete t.loopStep;
  l.f.tstore.save(l.f.team.root, [{ ...t, state: 'open', reworkRound: 1 }]);
  assert.deepStrictEqual(c.cancels, [], 'ENTER: a board write alone sends no cancel');
  l.f.m._taskDone(l.f.seat('team-hand'), l.f.team, l.intent('done', 'round two'), () => {});
  await first;
  await c.submitted(2);
  assert.deepStrictEqual(c.cancels, [['p1', 'job-1', 'push']]);
  assert.deepStrictEqual(c.ids, ['job-1', 'job-2']);
  assert.deepStrictEqual(c.states, [false, false], 'job-2 was not stopped by job-1\'s cancel');
  assert.deepStrictEqual([l.f.one().loopStep, l.f.one().reworkRound, l.f.one().verifyHold], ['verify', 1, undefined]);
  l.f.m._cancelBoxRuns(l.f.team, 'runner-off');
  await Promise.all(l.loops);
  assert.deepStrictEqual(c.cancels.map((x) => x[1]), ['job-1', 'job-2']);
});

test('t2402: gate:off while the verify box job is running cancels it and re-enters verify on the home suite', async () => {
  const l = flightLoop(GATE_HOLD);
  const c = flightClient('running');
  l.b.holder.client = c.client;
  l.seed({ boxRetry: { attempts: 1, nextAt: 0, lastEndedAt: 0, inFlight: true } });
  l.f.m._runTicketLoop(l.f.team, 't1');
  await c.submitted(1);
  const replies = [];
  await l.f.m._handleTeamRunner(l.f.team, { gate: 'off' }, (m) => replies.push(m));
  assert.match(replies[0], /gate mode of team set to off/, 'ENTER: the gate verb ran');
  await Promise.all(l.loops);
  await Promise.all(l.loops);
  const t = l.f.one();
  assert.strictEqual(l.loops.length, 2, 'the cancelled run and one re-entry');
  assert.deepStrictEqual(c.cancels, [['p1', 'job-1', 'push']]);
  assert.deepStrictEqual(l.b.events, ['spawn'], 'the re-entry ran the home suite once');
  assert.deepStrictEqual([t.verifyHold, t.boxRetry, t.suiteProvenance.verify.decidedBy], [undefined, undefined, 'home']);
  assert.strictEqual(t.loopStep, 'review', 'verify passed on to review');
  assert.deepStrictEqual(l.f.esc(), [], 'the cancelled run escalated nothing');
  assert.deepStrictEqual(c.rows, []);
});

test('t2402: runner off while the verify box job is queued cancels it and re-enters verify on the home suite', async () => {
  const l = flightLoop(GATE_ON);
  const c = flightClient('queued');
  l.b.holder.client = c.client;
  l.seed();
  l.f.m._runTicketLoop(l.f.team, 't1');
  await c.submitted(1);
  await l.f.m._handleTeamRunner(l.f.team, { value: 'off' }, () => {});
  await Promise.all(l.loops);
  await Promise.all(l.loops);
  assert.deepStrictEqual(c.cancels, [['p1', 'job-1', 'push']]);
  assert.deepStrictEqual(l.b.events, ['spawn']);
  assert.deepStrictEqual([l.f.one().loopStep, l.f.one().suiteProvenance.verify.decidedBy], ['review', 'home']);
  assert.deepStrictEqual(l.f.esc(), [], 'the cancelled run escalated nothing');
});

test('t2402: a verify box job that finishes normally sends no cancel, and a later board change finds nothing in flight', async () => {
  const l = flightLoop(GATE_ON);
  const r = boxRemote('green', l.b.events);
  const cancels = [];
  l.b.holder.client = { ...r.client, cancel: async (...a) => { cancels.push(a); return { ok: true }; } };
  l.seed();
  await l.f.m._runTicketLoop(l.f.team, 't1');
  assert.deepStrictEqual(l.b.events, ['post'], 'ENTER: the box decided');
  assert.strictEqual(l.f.one().loopStep, 'review');
  l.f.m._reconcileTickets(l.f.team);
  assert.deepStrictEqual(cancels, []);
  assert.strictEqual(l.f.m._boxFlights.size, 0);
});

test('t2402: a cancel that fails at the transport is logged once and the verify still ends as not-current', async () => {
  const l = flightLoop(GATE_HOLD);
  const tried = [];
  const c = flightClient('queued', { cancel: async (peer, id) => { tried.push(id); throw new Error('runner unreachable'); } });
  l.b.holder.client = c.client;
  l.seed();
  const run = l.f.m._runTicketLoop(l.f.team, 't1');
  await c.submitted(1);
  l.f.m._taskReject(l.f.seat('lead'), l.f.team, l.intent('reject'), () => {});
  await run;
  assert.deepStrictEqual(tried, ['job-1']);
  assert.deepStrictEqual(l.f.logs.filter((x) => /cancel of box job/.test(x.msg)).map((x) => [x.level, x.msg]), [
    ['warn', 'ticket t1: cancel of box job job-1 (not-current) failed — runner unreachable'],
  ]);
  const t = l.f.one();
  assert.deepStrictEqual([t.state, t.verifyHold], ['open', undefined]);
  assert.deepStrictEqual(l.b.events, []);
  assert.deepStrictEqual(c.rows, []);
  assert.strictEqual(l.f.esc().length, 0, 'no escalation');
});

test('t2402: a post-merge box run is not cancelled when the ticket changes underneath it', async () => {
  const l = flightLoop(GATE_ON);
  const r = boxRemote('green', l.b.events);
  const cancels = [];
  let go = null;
  let called = false;
  let seen = null;
  const submitted = new Promise((res) => { seen = res; });
  const gate = new Promise((res) => { go = res; });
  l.b.holder.client = {
    ...r.client,
    run: (o) => { called = true; seen(); o.onSubmitted({ jobId: 'merge-job', attempt: 1 }); return gate.then(() => r.client.run(o)); },
    cancel: async (...a) => { cancels.push(a); return { ok: true }; },
  };
  const running = l.f.m._runTicketSuite(l.f.team, l.f.one(), null, { merge: true });
  await submitted;
  assert.ok(called, 'ENTER: the post-merge box job was submitted');
  l.f.tstore.save(l.f.team.root, [{ ...l.f.one(), state: 'open', reworkRound: 3 }]);
  l.f.m._reconcileTickets(l.f.team);
  l.f.m._cancelBoxRuns(l.f.team, 'gate-off');
  go();
  const out = await running;
  assert.deepStrictEqual([out.decidedBy, out.cancelled, out.green], ['box', undefined, true]);
  assert.deepStrictEqual(cancels, []);
  assert.deepStrictEqual(l.b.events, ['post']);
});

test('t2418: a box run killed at the team runMs holds the verify and the lead notice names the limit and the last output lines', async () => {
  const p = provenanceLoop({ testRunner: { ...GATE_HOLD, runMs: 30 * 60 * 1000 }, box: true });
  const killed = boxRemote('runner killed', p.b.events);
  p.b.holder.client = killed.client;
  p.seed();
  await p.loop();
  const notes = heldNotes(p.b.f);
  assert.ok(notes.length === 1 && notes[0].includes('TOTALS: 4 pass, 1 fail, 5 tests'), `ENTER: ${notes}`);
  assert.deepStrictEqual(notes, [
    '[ticket t1 HELD] the box did not decide (run budget): the suite did not finish within 1800000ms (killed); last output: ✖ box only (2ms) | TOTALS: 4 pass, 1 fail, 5 tests. Not run on the home suite (fallback:hold).\n'
    + 'The run or queue limit was hit; try again with [agent:task verify t1] when the runner has room.',
  ]);
});

const HOME_AT = Date.parse('2026-12-22T10:49:38.000Z');
const homeNotes = (f) => f.gated.filter((g) => g.target === 'lead' && /the runner did not decide the/.test(g.body)).map((g) => g.body);

function homeRunLoop(t, { mode = 'runner killed', testRunner = GATE_ON, onRun = null, extraDeps = {}, suite = 'green' } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: HOME_AT });
  const p = provenanceLoop({ testRunner: { ...testRunner, runMs: 30 * 60 * 1000 }, box: true, suite, extraDeps });
  const f = p.b.f;
  const r = boxRemote(mode, p.b.events);
  p.b.holder.client = { ...r.client, run: async (o) => {
    if (onRun) onRun();
    const out = await r.client.run(o);
    t.mock.timers.setTime(Date.now() + 30 * 60 * 1000);
    return out;
  } };
  const atSpawn = [];
  p.b.events.push = function (e) {
    if (e === 'spawn') atSpawn.push({ toLead: f.gated.filter((g) => g.target === 'lead').length, board: f.m._taskListText(f.team, 'open', Date.now()) });
    return Array.prototype.push.call(this, e);
  };
  return { ...p, f, atSpawn, tree: pathReal.join(p.b.repo.dir, 'wt') };
}

for (const [mode, lead] of [
  ['runner killed', '[ticket t1] the runner did not decide the verify suite (run budget) at 2026-12-22T11:19:38.000Z, 30 min after the attempt began: the suite did not finish within 1800000ms (killed); last output: ✖ box only (2ms) | TOTALS: 4 pass, 1 fail, 5 tests.\n'],
  ['cancelled', '[ticket t1] the runner did not decide the verify suite (outcome unknown) at 2026-12-22T11:19:38.000Z, 30 min after the attempt began: cancelled on runner; last output: ✖ box only (2ms) | TOTALS: 4 pass, 1 fail, 5 tests.\n'],
]) {
  test(`t2922: _announceHomeRun, _stampHomeSuite — a verify whose box ends "${mode}" under fallback:home sends the lead one notice before the home suite spawns, and the board names the home run`, async (t) => {
    const p = homeRunLoop(t, { mode });
    p.seed({ closedAt: HOME_AT });
    await p.loop();
    assert.strictEqual(p.b.events.filter((e) => e === 'spawn').length, 1, 'ENTER: one home suite');
    assert.strictEqual(p.f.created.length, 1, 'ENTER: the home pass spawned the reviewer');
    assert.strictEqual(p.atSpawn[0].toLead, 1, 'the notice precedes the spawn');
    assert.deepStrictEqual(homeNotes(p.f), [`${lead}The full suite now runs on this host in ${p.tree}, limit 111 min. A pass spawns the reviewer; a failure is re-measured once; a kill at the 111 min limit escalates to you.`]);
    assert.ok(p.atSpawn[0].board.includes('t1 [done] in verify: suite run 1 (30m), suite at home (0s of 111 min) '), p.atSpawn[0].board);
    assert.ok(!('verifyPhase' in p.f.one()), 'the mark goes with the phase');
  });
}

for (const mode of ['green', 'red']) {
  test(`t2922: a verify the box decides ${mode} sends no home run notice`, async (t) => {
    const p = homeRunLoop(t, { mode });
    p.seed();
    await p.loop();
    assert.strictEqual(p.b.events.join(), mode === 'green' ? 'post' : 'post,post', 'ENTER: the box decided every run');
    assert.deepStrictEqual(homeNotes(p.f), []);
  });
}

for (const [answer, logged] of [
  [{ held: 'permission question' }, 'home run notice for t1 did not reach the lead: permission question'],
  [{ error: 'no such agent "lead"' }, 'home run notice for t1 did not reach the lead: no such agent "lead"'],
  [{ parked: 'park-1', held: 'busy' }, null],
]) {
  test(`t2922: _announceHomeRun — a home run notice answered ${JSON.stringify(answer)} ${logged ? 'is logged as not delivered' : 'counts as delivered'}`, async (t) => {
    const p = homeRunLoop(t);
    const inner = p.f.m._gatedDeliver;
    p.f.m._gatedDeliver = (target, sender, body, ...rest) => {
      const r = inner.call(p.f.m, target, sender, body, ...rest);
      return /the runner did not decide the/.test(body) ? answer : r;
    };
    p.seed();
    await p.loop();
    assert.strictEqual(homeNotes(p.f).length, 1, 'ENTER: the notice was sent');
    assert.strictEqual(p.atSpawn.length, 1, 'the home suite runs either way');
    assert.deepStrictEqual(p.f.logs.filter((l) => /home run notice/.test(l.msg)).map((l) => l.msg), logged ? [logged] : []);
  });
}

test('t2922: _gateFallback — fallback:hold set while the verify is on the runner holds that run: one HELD notice, no home suite, no home run notice', async (t) => {
  let live = GATE_ON;
  const p = homeRunLoop(t, { onRun: () => { live = GATE_HOLD; }, extraDeps: { loadManifest: () => ({ name: 'team', testRunner: live }) } });
  p.seed();
  await p.loop();
  assert.strictEqual(p.f.team.testRunner.fallback, undefined, 'ENTER: the loop still holds the team object it started with');
  assert.strictEqual(live, GATE_HOLD, 'ENTER: the setting changed during the run');
  assert.deepStrictEqual(p.atSpawn, []);
  assert.strictEqual(p.f.one().verifyHold.step, 'verify: box');
  assert.strictEqual(heldNotes(p.f).length, 1);
  assert.deepStrictEqual(homeNotes(p.f), []);
  assert.strictEqual(p.f.logs.filter((l) => /box run did not decide \(run budget\).*; the ticket is held \(fallback:hold\)$/.test(l.msg)).length, 1);
});

test('t2922: _gateFallback — fallback:home set while a verify started under hold is on the runner runs it at home, announced once', async (t) => {
  let live = GATE_HOLD;
  const p = homeRunLoop(t, { testRunner: GATE_HOLD, onRun: () => { live = GATE_ON; }, extraDeps: { loadManifest: () => ({ name: 'team', testRunner: live }) } });
  p.seed();
  await p.loop();
  assert.strictEqual(p.atSpawn.length, 1);
  assert.strictEqual(p.f.one().verifyHold, undefined);
  assert.deepStrictEqual(heldNotes(p.f), []);
  assert.strictEqual(homeNotes(p.f).length, 1);
});

test('t2922: a re-measure that falls back home says what its result can change: nothing after a box red, the review after a home red', async () => {
  const afterBox = remeasureLoop({ second: undecided('run-budget', 'too long') });
  afterBox.p.seed();
  await afterBox.p.loop();
  assert.strictEqual(afterBox.calls(), 2, 'ENTER: the box red was re-measured');
  const box = homeNotes(afterBox.f);
  assert.strictEqual(box.length, 1);
  assert.match(box[0], /limit 111 min\. This is the re-measure of a red the runner decided, and that red stands whatever this run says: the ticket goes back to the hand\.$/);

  const p = provenanceLoop({ testRunner: GATE_ON, box: true, suite: 'red' });
  p.b.f.m._boxDecide = undecided('run-budget', 'too long');
  p.seed();
  await p.loop();
  assert.deepStrictEqual(p.b.events, ['spawn', 'spawn'], 'ENTER: both runs were at home');
  const home = homeNotes(p.b.f);
  assert.strictEqual(home.length, 2, 'one per fallback');
  assert.match(home[0], /A pass spawns the reviewer; a failure is re-measured once; a kill at the 111 min limit escalates to you\.$/);
  assert.match(home[1], /This is the re-measure of a red run: a pass spawns the reviewer; a failure or a kill at the 111 min limit sends the ticket back to the hand\.$/);
});

test('t2423: a gate run never carries named files — the local verify spawns runner --reporter=dot alone, and the gate:on box run sends scope full with no files', async () => {
  const s = shadowLoop(SHADOW_LOCAL.green);
  const off = await s.run({ peer: 'runner-1', hands: 'all', gate: 'off' }, null);
  assert.strictEqual(off.spawns.length, 1, 'ENTER: the local gate spawned once');
  assert.deepStrictEqual(off.spawns[0].args.slice(1), ['--reporter=dot']);
  assert.match(off.spawns[0].args[0], /scripts[\\/]run-tests\.js$/);
  assert.strictEqual(off.spawns[0].env.CLODEX_SUITE_NAMED, undefined);
  const b = boxLoop(SHADOW_LOCAL.green);
  const r = boxRemote('green', b.events);
  const sent = [];
  await b.run(GATE_ON, { ...r.client, run: (o) => { sent.push(o); return r.client.run(o); } });
  assert.strictEqual(sent.length, 1, 'ENTER: the box run was submitted');
  assert.deepStrictEqual([sent[0].scope, 'files' in sent[0], 'named' in sent[0]], ['full', false, false]);
});

test('t2439: runner rm of the member a verify box job runs on stops it as superseded and re-enters verify; a flight on another member is untouched', async () => {
  const l = flightLoop({ ...GATE_ON, pool: [{ peer: 'runner-2' }] });
  const c = flightClient('queued');
  l.b.holder.client = c.client;
  l.seed();
  l.f.m._runTicketLoop(l.f.team, 't1');
  await c.submitted(1);
  const other = [];
  l.f.m._boxFlights.set('other', { root: l.f.team.root, team: l.f.team.name, id: 't9', round: 0, runnerOf: () => 'runner-2', stop: (cause) => other.push(cause) });
  const replies = [];
  await l.f.m._handleTeamRunner(l.f.team, { value: 'rm', target: 'runner-1' }, (m) => replies.push(m));
  for (let i = 0; i < 500 && !c.cancels.length; i += 1) await new Promise((res) => setImmediate(res));
  assert.deepStrictEqual(c.cancels, [['p1', 'job-1', 'push']]);
  assert.match(replies[0], /; stopped 1 job bound to it$/);
  await Promise.all(l.loops);
  assert.deepStrictEqual(other, []);
  assert.strictEqual(l.loops.length, 2, 'verify re-entered once');
});

test('t2483: a verify decided on an owner-customised box says so with the label in the notice; an uncustomised one does not', async () => {
  const b = boxLoop(SHADOW_LOCAL.red);
  const out = await b.run(GATE_ON, boxRemote('custom green', b.events).client, true);
  assert.deepStrictEqual([out.decidedBy, out.green, out.box.custom], ['box', true, { fingerprint: '64c1563c2aa1', label: 'card-a' }]);
  assert.strictEqual(b.f.m._suiteWhere(out), ' (box) on an owner-customised box (card-a)');
  assert.strictEqual(b.f.m._suiteWhere({ ...out, box: { ...out.box, custom: { fingerprint: '64c1563c2aa1', label: null } } }), ' (box) on an owner-customised box (64c1563c2aa1)');
  const plain = await b.run(GATE_ON, boxRemote('green', b.events).client, true);
  assert.deepStrictEqual(['custom' in plain.box, b.f.m._suiteWhere(plain)], [false, ' (box)']);
});
