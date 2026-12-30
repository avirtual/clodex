'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { stepText } = require('../ticket-step');
const loop = require('./helpers/ticket-loop-verify-fixture');
const merge = require('./lib/ticket-auto-merge-fixture');

const AGE = /\(\d+[smhd]\)$/;
const teamDeps = () => {
  const deps = { listTeams: () => ['team'], loadManifest: () => deps.team };
  return deps;
};
const follow = (f, deps) => { deps.team = f.team; f.m._reconcileTickets(f.team); f.broadcasts.length = 0; };
const pushed = (f, name) => f.broadcasts.filter((b) => b.channel === 'session-ticket' && b.msg.name === name).map((b) => b.msg.ticketStep);
const changes = (f, name) => pushed(f, name).map((s) => (s ? s.text.replace(AGE, '(age)') : null)).filter((t, i, all) => t !== all[i - 1]);

function verifyLoop(suite) {
  const repo = loop.mkRepo();
  loop.commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const deps = teamDeps();
  const f = loop.mkLoop({ repo, suite, extraDeps: deps });
  follow(f, deps);
  return { repo, f, start: async () => {
    f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', closedAt: Date.now(), loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
    await f.m._runTicketLoop(f.team, 't1');
    await new Promise((r) => setImmediate(r));
  } };
}

test('_seatTicketStep, _ticketStepReader: a seat\'s step follows its ticket from the first suite run through the second to the review', async () => {
  const { f, start } = verifyLoop('flaky');
  await start();
  assert.strictEqual(f.created.length, 1, 'ENTER: a reviewer was spawned');
  assert.deepStrictEqual(changes(f, 'team-hand'), [
    'checking: waiting for the suite (age)', 'checking: suite running (age)', 'in review, round 1 (age)',
  ]);
  const runs = [...new Set(pushed(f, 'team-hand').filter((s) => s.code === 'checking').map((s) => s.since))];
  assert.strictEqual(runs.length, 2, 'the second run is pushed with its own start');
  const last = pushed(f, 'team-hand').pop();
  assert.deepStrictEqual(last, { code: 'review', text: `in review, round 1 (${AGE.exec(last.text)[0].slice(1)}`, since: last.since });
  assert.ok(Number.isFinite(last.since));
  const { ticket, ticketStep } = f.m.list().find((s) => s.name === 'team-hand');
  assert.deepStrictEqual([ticket, ticketStep.code, ticketStep.since], [null, 'review', last.since], 'the first paint says the same');
  assert.strictEqual(f.m.list().find((s) => s.name === 'lead').ticketStep, null);
});

test('a verify suite that waits its turn pushes its place, then the run', async () => {
  const { repo, f, start } = verifyLoop('green');
  const lock = path.join(repo.dir, '.test-digest.lock');
  const go = path.join(repo.dir, 'go');
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
  fs.writeFileSync(path.join(repo.dir, 'wt', 'scripts', 'run-tests.js'), [
    "const fs = require('fs');",
    'const lock = process.env.CLODEX_TEST_LOCK_DIR;',
    "fs.mkdirSync(`${lock}.queue/1-000000001-${process.pid}`, { recursive: true });",
    "fs.writeSync(2, 'run-tests: queued behind pid 1\\n');",
    `for (let n = 0; n < 200 && !fs.existsSync(${JSON.stringify(go)}); n += 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);`,
    'fs.rmSync(`${lock}.queue`, { recursive: true });',
    "fs.writeFileSync(`${lock}/pid`, String(process.pid));",
    "fs.writeSync(2, 'run-tests: lock acquired after 0:01\\n');",
    "console.log('TOTALS: 5 pass, 0 fail, 5 tests');",
  ].join('\n'));
  const send = f.m._broadcast;
  f.m._broadcast = (channel, msg) => {
    send(channel, msg);
    if (channel === 'session-ticket' && msg.ticketStep && / ahead /.test(msg.ticketStep.text)) fs.writeFileSync(go, '');
  };
  await start();
  assert.ok(changes(f, 'team-hand').includes('checking: waiting for the suite, 1 run ahead (age)'), changes(f, 'team-hand').join(' | '));
});

test('a suite that cannot run pushes the stop and the step it stopped at', async () => {
  const { f, start } = verifyLoop('crash');
  await start();
  assert.strictEqual(f.esc().length, 1, 'ENTER: the loop escalated');
  const stop = pushed(f, 'team-hand').pop();
  assert.ok(Number.isFinite(f.one().verifyHold.at), 'ENTER: the stop is dated on the row');
  assert.deepStrictEqual([stop.code, stop.text.replace(AGE, '(age)'), stop.since], ['stopped', 'stopped: needs the lead (verify: suite) (age)', f.one().verifyHold.at]);
});

test('an accepted ticket pushes the queue, the merge and the run on master, and leaves with its close-out', async () => {
  const deps = teamDeps();
  const { f, run } = merge.landingFixture('green', { extraDeps: deps });
  follow(f, deps);
  f.tstore.save(f.team.root, f.tstore.load(f.team.root).map(({ loopStep, ...t }) => ({ ...t, verdict: 'ACCEPT', reviewedAt: Date.now() })));
  f.m._stampMergeWaiting(f.team, 't1', 'queued');
  await run();
  assert.ok(f.one().closedOut, 'ENTER: the merge landed and closed the ticket');
  assert.deepStrictEqual(changes(f, 'team-hand').slice(0, 3), ['accepted: merge queued (age)', 'accepted: merging (age)', 'merged: verifying on master (age)']);
  assert.strictEqual(pushed(f, 'team-hand').pop(), null);
});

test('a merge behind an unverified one pushes what it waits on, and the end of the hold moves both tickets on', async () => {
  const deps = teamDeps();
  const { f, repo, park } = await merge.heldFixture({ extraDeps: deps });
  f.seat('team-hand-2');
  f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => (t.id === 't2' ? { ...t, assignee: 'team-hand-2' } : t)));
  follow(f, deps);
  await park();
  assert.strictEqual(f.one('t2').mergeWaiting, 'trunk-held', 'ENTER: t2 waits');
  assert.deepStrictEqual(changes(f, 'team-hand-2').slice(-1), ["accepted: waiting on t1's unverified merge (age)"]);
  const held = f.m.list().find((s) => s.name === 'team-hand').ticketStep;
  assert.deepStrictEqual([held.code, held.text.startsWith('merge not verified: '), held.since], ['merge-unverified', true, merge.holdOf(repo).since]);
  merge.plantRunner(repo, 'green');
  f.broadcasts.length = 0;
  await merge.leadVerb(f, 'unhold', { body: 'ran it by hand' });
  await f.m._mergeChain;
  assert.strictEqual(merge.holdOf(repo) && merge.holdOf(repo).state, null, 'ENTER: nothing holds master');
  assert.strictEqual(pushed(f, 'team-hand').pop(), null, 't1 is closed out');
  assert.ok(changes(f, 'team-hand-2').includes('merged: verifying on master (age)'), changes(f, 'team-hand-2').join(' | '));
});

test('_pushTicketSteps, _seatOpenTicket, _broadcastTicketStep: a save that changes no step pushes nothing', () => {
  const { f } = verifyLoop('green');
  const note = () => f.m._recordTicketEvent(f.team.root, 't1', { kind: 'nudge', by: 'ticket-loop' });
  note();
  assert.strictEqual(f.one().events.length, 1, 'ENTER: the board was saved');
  assert.deepStrictEqual(pushed(f, 'team-hand'), []);
  f.tstore.save(f.team.root, [{ ...f.one(), reworkRound: 1 }]);
  note();
  assert.deepStrictEqual(pushed(f, 'team-hand').map((s) => stepText(s, 0)), ['rework, round 1']);
});

test('an open ticket whose spec started no turn pushes the stop, and the lead\'s next assign takes it back', () => {
  const { f } = verifyLoop('green');
  assert.strictEqual(f.one().state, 'open', 'ENTER: the seat holds an open ticket');
  f.m._escalateTicket(f.team, 't1', 'spec-undelivered', 'the seat never started a turn', 'written twice');
  assert.strictEqual(f.esc().length, 1, 'ENTER: the lead was told');
  const stop = pushed(f, 'team-hand').pop();
  assert.deepStrictEqual([stop.code, stop.text.replace(AGE, '(age)'), stop.since], ['stopped', 'stopped: needs the lead (spec-undelivered) (age)', f.one().events.find((e) => e.kind === 'escalated').at]);
  f.m._recordTicketEvent(f.team.root, 't1', { kind: 'assign', by: 'lead', to: 'team-hand' });
  assert.deepStrictEqual(pushed(f, 'team-hand').pop(), { code: 'working', text: 'working', since: null });
});

test('_runHoldVerify: a verify of a held merge pushes the run before the suite starts', async () => {
  const deps = teamDeps();
  const { f, repo } = await merge.heldFixture({ extraDeps: deps }, []);
  follow(f, deps);
  merge.plantRunner(repo, 'green');
  f.broadcasts.length = 0;
  const real = f.m._verifyLandedMerge.bind(f.m);
  let before = null;
  f.m._verifyLandedMerge = (o) => { before = changes(f, 'team-hand'); return real(o); };
  await merge.leadVerb(f, 'verify');
  assert.deepStrictEqual(before, ['merged: verifying on master (age)']);
});
