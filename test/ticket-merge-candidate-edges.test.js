'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');

const { git, holdOf, LANDED, ACCEPT, trunkWork, addMergeTicket, plantLock, clearLock, bootLoop, hostHoldFor, waitings } = require('./lib/ticket-auto-merge-fixture');
const fixture = require('./lib/merge-candidate-fixture');
const { testMergeHold } = require('./lib/merge-hold-fixture');
const { aheadTests } = require('./lib/run-ahead');
const { ticketStep } = require('../ticket-step');
const realGit = require('../git-worktree');

const candidateFixture = (suites, over = {}) => fixture.candidateFixture(suites, { ...over, ticketOver: { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined, ...over.ticketOver } });

const ahead = aheadTests(3);

const verb = async (c, sub, { id = 't1', body = '' } = {}) => {
  const { m, team } = c.f;
  const said = [];
  const say = (t) => said.push(t);
  const fn = { reject: '_taskReject', respec: '_taskRespec', cancel: '_taskCancel', accept: '_taskAccept', retry: '_taskRetry' }[sub];
  await m[fn](m.sessions.get('lead'), team, { type: 'task', sub, id, body }, say, say);
  return said.join('\n');
};
const stepOf = (c, id = 't1') => ticketStep(c.f.tstore.load(c.f.team.root).find((t) => t.id === id), null, null, Date.now()).text.replace(/ \([^()]*\)$/, '');
const ownerFiles = (c) => { const d = `${c.repo.dir}/.git/clodex/merge-candidates`; return fs.existsSync(d) ? fs.readdirSync(d) : []; };
const nothingLeft = (c) => {
  const row = c.f.one();
  assert.deepStrictEqual([c.f.masterHead(), c.published.length, holdOf(c.repo), c.f.landed().length, c.f.esc().length], [c.before, 0, null, 0, 0]);
  assert.deepStrictEqual([row.mergeWaiting, row.mergeCandidate, row.mergeError, row.closedOut], [undefined, undefined, undefined, undefined]);
  assert.deepStrictEqual([c.scratch(), ownerFiles(c)], [[1, 0], []]);
};
const REDS = ['the merge broke this', 'and this one too'];

for (const [sub, body, state, over] of [
  ['reject', 'not yet', 'open'],
  ['respec', 'Do the other thing\nwith care', 'open'],
  ['cancel', 'not wanted', 'cancelled'],
  ['cancel', 'a promotion', 'cancelled', { ticketOver: { promotion: { staging: 'staging' } } }],
]) {
  test(`t3024: _stopVerifySuite, _respecUnderTest, _replaceSpec — task ${sub}${over ? ' of a promotion' : ''} during the candidate suite kills the run and leaves nothing merged, nothing behind and no escalation`, ahead(async () => {
    let said = null;
    const c = candidateFixture(['hang'], { ...over, extraDeps: { ticketSuiteTimeoutMs: 30000 }, during: (x) => setImmediate(() => { said = verb(x, sub, { body }); }) });
    const real = c.f.m._runCandidateSuite;
    let suite = null;
    c.f.m._runCandidateSuite = async function run(...a) { const r = await real.apply(this, a); suite = r.suite; return r; };
    await c.f.m._queueAutoMerge(c.f.team, 't1', LANDED, ACCEPT);
    assert.strictEqual(suite.cancelled, sub === 'cancel' ? 'cancelled' : 'rejected', 'the run was stopped, it did not end by itself');
    assert.match(await said, /the test of its merge was stopped and nothing was merged/);
    assert.deepStrictEqual([c.f.one().state, c.candidateRuns().length], [state, 1]);
    nothingLeft(c);
    if (sub === 'respec') {
      assert.deepStrictEqual([c.f.one().spec, c.f.one().title, c.f.one().respecs.length, c.f.one().reworkRound], [body, 'Do the other thing', 1, 1]);
      assert.ok(c.f.gated.some((g) => g.target === 'team-hand' && g.body.includes(body)), 'the hand got the new spec');
    }
  }));
}

test('t3024: _testMergeCandidate — a reject while the would-be merge is built starts no suite', ahead(async () => {
  let c = null;
  c = candidateFixture(['green'], { gitOver: { buildMergeCandidate: async (o) => { const r = await realGit.buildMergeCandidate(o); await verb(c, 'reject', { body: 'no' }); return r; } } });
  let suites = 0;
  const real = c.f.m._runCandidateSuite;
  c.f.m._runCandidateSuite = function run(...a) { suites += 1; return real.apply(this, a); };
  await c.run();
  assert.deepStrictEqual([suites, c.f.one().state], [0, 'open']);
  nothingLeft(c);
}));

test('t3024: _mergeThroughCandidate — a reject before the build leaves an open row unstamped', ahead(async () => {
  let c = null;
  c = candidateFixture(['green']);
  c.f.m._candidateRunElsewhere = async () => { await verb(c, 'reject', { body: 'no' }); return false; };
  await c.run();
  assert.deepStrictEqual([c.built.length, c.f.one().state], [0, 'open']);
  nothingLeft(c);
}));

test('t3024: _suiteVeto — task accept during the candidate suite is refused, and the merge goes on to land', ahead(async () => {
  let said = null;
  const c = candidateFixture(['green'], { during: (x) => { said = verb(x, 'accept'); } });
  await c.run();
  assert.match(await said, /ticket t1 NOT accepted — its merge is being tested/);
  assert.deepStrictEqual([c.f.masterHead(), c.f.one().closedOut, c.f.one().acceptedBy], [c.built[0].sha, true, 'ticket-loop']);
}));

test('t3024: candidatePublishing — cancel, respec and reject are refused while the tested merge is published', ahead(async () => {
  const said = [];
  let c = null;
  c = candidateFixture(['green'], { gitOver: { publishMergeCandidate: async (o) => {
    for (const sub of ['cancel', 'respec', 'reject']) said.push(await verb(c, sub, { body: 'too late' }));
    return realGit.publishMergeCandidate(o);
  } } });
  await c.run();
  assert.deepStrictEqual(said.map((s) => /is being published, or will be settled after the restart;/.test(s)), [true, true, true], said.join('\n'));
  assert.deepStrictEqual([c.f.masterHead(), c.f.one().closedOut, c.f.one().respecs, c.f.one().reworkRound], [c.built[0].sha, true, undefined, undefined]);
}));

test('t3024: _autoMergeTicket — a stopped run does not clear the queue stamp of a later accepted round', ahead(async () => {
  const c = candidateFixture(['green'], { during: async (x) => {
    verb(x, 'reject', { body: 'again' });
    x.f.tstore.save(x.f.team.root, [{ ...x.f.one(), state: 'done', verdict: 'ACCEPT', reviewRound: 2, mergeWaiting: 'queued' }]);
  } });
  await c.f.m._autoMergeTicket(c.f.team, 't1', { ...LANDED, reworkRound: 0 }, ACCEPT);
  assert.deepStrictEqual([c.f.masterHead(), c.f.one().mergeWaiting], [c.before, 'queued']);
  assert.deepStrictEqual([c.f.esc().length, c.published.length, c.scratch()], [0, 0, [1, 0]]);
}));

test('t3024: _retryMerge — at the rebuild cap the lead gets the cap, the base and the tip, and task retry starts the count again', ahead(async () => {
  const c = candidateFixture(['green'], { during: (x, n) => { if (n < 6) x.operatorCommit(`hotfix-${n}.txt`); } });
  await c.run();
  const { body } = c.f.esc()[0];
  const last = c.built[3];
  for (const part of ['3 rebuilds is its limit', last.base.slice(0, 12), last.tip.slice(0, 12), 'The ACCEPT stands', '[agent:task retry t1]']) assert.ok(body.includes(part), `${part}\n${body}`);
  assert.deepStrictEqual([c.built.length, c.f.esc().length, c.f.one().state, c.f.one().verdict, stepOf(c)], [4, 1, 'done', 'ACCEPT', 'stopped: needs the lead (merge: trunk-moved)']);
  assert.match(await verb(c, 'retry'), /the merge of tl-1 is queued again/);
  await c.f.m._mergeChain;
  assert.deepStrictEqual([c.built.length, c.f.masterHead(), c.f.one().closedOut, c.f.one().mergeError, c.f.esc().length], [6, (c.built[5] || {}).sha, true, undefined, 1]);
}));

const LIMIT = 987654;
for (const [what, suite, over] of [['no totals line', 'crash'], ['zero tests', 'zero'], ['a timeout', 'hang', { extraDeps: { ticketSuiteTimeoutMs: LIMIT } }]]) {
  test(`t3024: _retryMerge — a candidate run with ${what} is escalated once and never published, and task retry runs it again`, (suite === 'hang' ? ahead.alone : ahead)(async (t) => {
    const c = candidateFixture([suite, 'green'], over);
    const real = setTimeout;
    let armed = 0;
    if (over) {
      const timer = mock.method(global, 'setTimeout', (fn, ms, ...a) => {
        if (ms === LIMIT) armed += 1;
        return real(fn, ms === LIMIT && armed === 1 ? 0 : ms, ...a);
      });
      t.after(() => timer.mock.restore());
    }
    await c.run();
    assert.deepStrictEqual([c.published.length, c.f.masterHead(), c.f.esc().length, c.f.one().mergeError], [0, c.before, 1, 'candidate-undecided']);
    assert.ok(c.f.esc()[0].body.includes('To run this step again: [agent:task retry t1]'));
    await verb(c, 'retry');
    await c.f.m._mergeChain;
    assert.deepStrictEqual([c.candidateRuns().length, c.f.masterHead(), c.f.one().closedOut, c.f.esc().length], [2, c.built[1].sha, true, 1]);
    assert.strictEqual(armed, over ? 2 : 0, 'each timed run has its own limit, and only that of the first is up');
  }));
}

test('t3024: _taskRetry — a merge step the candidate lane does not offer for retry is still refused', ahead(async () => {
  const c = candidateFixture(['green'], { during: (x) => fs.writeFileSync(`${x.repo.dir}/base.txt`, 'edited\n') });
  await c.run();
  assert.strictEqual(c.f.one().mergeError, 'dirty', 'ENTER: stopped at another step');
  assert.match(await verb(c, 'retry'), /a step task retry does not re-run/);
  assert.deepStrictEqual([c.built.length, c.f.one().mergeWaiting], [1, undefined]);
}));

test('t3024: a trunk under a merge hold is neither built on nor tested; the ticket says whose merge it waits on and merges once the hold ends', ahead(async () => {
  const other = testMergeHold();
  const c = candidateFixture(['green']);
  const key = await other.keyFor(c.repo.dir, 'master');
  assert.strictEqual(other.claim(key, { ticket: 't9', team: 'other' }, 60000).ok, true);
  await c.run();
  assert.deepStrictEqual([c.built.length, c.runs.length, c.f.one().mergeWaiting], [0, 0, 'trunk-held']);
  assert.match(stepOf(c), /^accepted: waiting on t9( of team other)?'s unverified merge$/);
  other.release(key, { how: 'override' });
  await c.retries.drain();
  assert.deepStrictEqual([c.built.length, c.f.masterHead(), c.f.one().closedOut], [1, (c.built[0] || {}).sha, true]);
}));

for (const [known, hand] of [[REDS, false], [REDS.slice(0, 1), true]]) {
  test(`t3024: _sendBackBySuite — a red whose tests ${hand ? 'include one new to' : 'all failed before on'} the trunk goes ${hand ? 'back to the hand' : 'to the lead as trunk-red, not to the hand'}, and holds nothing`, ahead(async () => {
    const c = candidateFixture(['red']);
    const holds = testMergeHold();
    const key = await holds.keyFor(c.repo.dir, 'master');
    fs.mkdirSync(`${c.repo.dir}/.git/clodex/merge-holds`, { recursive: true });
    assert.strictEqual(holds.recordResult(key, { merge: { team: 'team', ticket: 't8' }, by: 'x', result: { sha: c.before, at: 1, failing: known } }).ok, true);
    await c.run();
    const row = c.f.one();
    assert.deepStrictEqual([c.candidateRuns().length, c.f.masterHead(), holdOf(c.repo), row.state, row.sentBackBy, row.mergeError, c.f.esc().length],
      hand ? [2, c.before, null, 'open', 'suite', undefined, 0] : [2, c.before, null, 'done', undefined, 'trunk-red', 1]);
    if (!hand) assert.ok(REDS.every((n) => c.f.esc()[0].body.includes(n)) && c.f.esc()[0].body.includes('[agent:task retry t1]'), c.f.esc()[0].body);
  }));
}

test('t3024: _stampMergeAhead — while a candidate is tested, each accepted ticket behind it names the one ahead of it', ahead(async () => {
  const seen = [];
  const c = candidateFixture(['green'], { more: [2, 3].map(trunkWork), during: (x, n) => {
    if (n === 1) seen.push(stepOf(x, 't1'), stepOf(x, 't2'), stepOf(x, 't3'), x.f.m._taskListText(x.f.team, 'done', Date.now()), x.f.m.inFlightMerges().join('\n'));
  } });
  for (const n of [2, 3]) addMergeTicket(c.f, c.repo, `t${n}`, `tl-${n}`, { mergeWaiting: 'queued' });
  for (const id of ['t1', 't2']) c.f.m._queueAutoMerge(c.f.team, id, LANDED, ACCEPT);
  await c.f.m._queueAutoMerge(c.f.team, 't3', LANDED, ACCEPT);
  assert.deepStrictEqual(seen.slice(0, 3), ['accepted: testing its merge', "accepted: waiting on t1's merge", "accepted: waiting on t2's merge"]);
  assert.match(seen[3], /^t2 .*\(merge waiting: queued behind t1\)/m);
  assert.match(seen[3], /^t3 .*\(merge waiting: queued behind t2\)/m);
  assert.doesNotMatch(`${seen[3]}\n${seen[4]}`, /post-merge/);
  assert.deepStrictEqual([c.f.landed().length, c.f.tstore.load(c.f.team.root).filter((t) => t.mergeWaitingHold || t.mergeWaiting)], [3, []]);
}));

const twoAccepted = (over = {}, row = {}) => {
  const seen = [];
  const c = candidateFixture(['green'], { ...over, more: [trunkWork(2)], ticketOver: { ...row }, during: (x, n) => {
    if (n === 1) seen.push(stepOf(x, 't1'), stepOf(x, 't2'), x.f.m._taskListText(x.f.team, 'done', Date.now()).match(/^t2 .*$/m)[0]);
  } });
  addMergeTicket(c.f, c.repo, 't2', 'tl-2', row);
  c.seen = seen;
  c.rows = () => c.f.tstore.load(c.f.team.root);
  c.waits = () => c.rows().map((t) => t.mergeWaiting);
  c.accept = async () => { for (const id of ['t1', 't2']) c.f.m._queueAutoMerge(c.f.team, id, LANDED, ACCEPT); await c.f.m._mergeChain; };
  return c;
};
const namesT1 = (c) => {
  assert.deepStrictEqual(c.seen.slice(0, 2), ['accepted: testing its merge', "accepted: waiting on t1's merge"]);
  assert.match(c.seen[2], /\(merge waiting: queued behind t1\)/);
  assert.deepStrictEqual([c.f.landed().length, c.rows().filter((t) => t.mergeWaitingHold || t.mergeWaiting)], [2, []]);
};

test('t3024: _stampMergeAhead — two tickets deferred by a suite lock: the retry that queues behind the other names it, not the lock that is gone', ahead(async (t) => {
  const c = twoAccepted();
  plantLock(c.repo);
  t.after(() => clearLock(c.repo));
  await c.accept();
  assert.deepStrictEqual(c.waits(), ['suite-in-flight', 'suite-in-flight'], 'ENTER: both wait for the lock');
  clearLock(c.repo);
  for (const { fn } of c.retries.scheduled.splice(0)) fn();
  await c.f.m._mergeChain;
  namesT1(c);
}));

test('t3024: _stampMergeAhead — two tickets parked behind a hold that ended: the second names the first, not the merge that held the trunk', ahead(async () => {
  const c = twoAccepted();
  const other = testMergeHold();
  const key = await other.keyFor(c.repo.dir, 'master');
  assert.strictEqual(other.claim(key, { ticket: 't9', team: 'other' }, 60000).ok, true);
  await c.accept();
  assert.deepStrictEqual(c.waits(), ['trunk-held', 'trunk-held'], 'ENTER: both wait behind t9');
  other.release(key, { how: 'override' });
  await c.retries.drain();
  namesT1(c);
}));

test('t3024: _stampMergeAhead — two merge tests cut short by a restart: the one queued second no longer reads as being tested', ahead(async () => {
  const c = twoAccepted({ bootTeams: true }, { mergeWaiting: 'testing-candidate' });
  await bootLoop(c.f);
  await c.f.m._mergeChain;
  namesT1(c);
}));

test('t3024: _parkHeldMerge — two tickets behind a hold that outlives a restart are not announced a second time', ahead(async () => {
  const c = twoAccepted({ bootTeams: true });
  const waiting = () => c.f.gated.filter((g) => g.body.includes('MERGE WAITING]')).length;
  const other = testMergeHold();
  const key = await other.keyFor(c.repo.dir, 'master');
  assert.strictEqual(other.claim(key, { ticket: 't9', team: 'other' }, 60000).ok, true);
  await c.accept();
  assert.deepStrictEqual([c.waits(), waiting()], [['trunk-held', 'trunk-held'], 2], 'ENTER: the lead was told of both');
  c.f.m._mergeTrunkHeld = undefined;
  await bootLoop(c.f);
  await c.f.m._mergeChain;
  assert.deepStrictEqual([c.waits(), waiting(), c.rows().map((t) => [t.mergeWaitingHold.ticket, 'parked' in t.mergeWaitingHold])], [['trunk-held', 'trunk-held'], 2, [['t9', false], ['t9', false]]]);
  assert.strictEqual(c.f.m._mergeTrunkHeld.size, 1, 'ENTER: the boot parked them again');
}));

test('t3024: a merge another team on the same root publishes during the run is not published over: trunk-moved, then tested again on top of it', ahead(async () => {
  let theirs = null;
  const c = candidateFixture(['green'], { more: [trunkWork(2)], during: (x, n) => {
    if (n !== 1) return;
    git(x.repo.dir, ['merge', '-q', '--no-ff', '-m', 'Merge t7: of another team', 'tl-2']);
    theirs = x.f.masterHead();
  } });
  await c.run();
  assert.deepStrictEqual(c.built.map((b) => b.base), [c.before, theirs]);
  assert.deepStrictEqual(c.published.map((p) => [p.base, p.trunk]), [[c.before, theirs], [theirs, theirs]], 'the first publish found the other merge');
  assert.deepStrictEqual(git(c.repo.dir, ['log', '--first-parent', '--format=%H', '-2', 'master']).split('\n'), [c.built[1].sha, theirs]);
}));

test('t3024: _stampMergeAhead — a merge already on the trunk, or tested and recorded, is not put back to queued', () => {
  const c = candidateFixture(['green']);
  c.f.m._mergeHeld = [{ team: c.f.team.name, ticketId: 't9' }];
  const after = (row) => {
    c.f.tstore.save(c.f.team.root, [{ ...c.f.one(), mergeCandidate: undefined, ...row }]);
    assert.strictEqual(c.f.m._stampMergeAhead(c.f.team, 't1'), true);
    return [c.f.one().mergeWaiting, (c.f.one().mergeWaitingHold || {}).ticket];
  };
  assert.deepStrictEqual([
    after({ mergeWaiting: 'merging' }),
    after({ mergeWaiting: 'testing-candidate', mergeCandidate: { sha: 'a'.repeat(40) } }),
    after({ mergeWaiting: 'testing-candidate', mergeCandidate: { rebuilds: 1 } }),
  ], [['merging', undefined], ['testing-candidate', undefined], ['queued', 't9']]);
});

test('t3027: _taskCancel — a cancel while the merge is tested sends nothing to a standing hand that has moved on, and the ack claims no delivery', ahead(async () => {
  let said = null;
  const c = candidateFixture(['hang'], { extraDeps: { ticketSuiteTimeoutMs: 30000 }, during: (x) => setImmediate(() => { said = verb(x, 'cancel', { body: 'not wanted' }); }) });
  const { f } = c;
  f.tstore.save(f.team.root, [f.one(), { id: 't5', state: 'open', spec: 'the next job', assignee: 'team-hand', role: 'hand', openedAt: 1, startedAt: 1, lastActivityAt: 1 }]);
  assert.strictEqual(f.m._ticketAssigneeSeat(f.team, f.one('t5')), 'team-hand', 'ENTER: the hand holds t5');
  await f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT);
  const ack = await said;
  assert.match(ack, /ticket t1 cancelled — the test of its merge was stopped and nothing was merged/);
  assert.doesNotMatch(ack, /next:|t5|delivered/);
  assert.deepStrictEqual([f.gated.filter((g) => g.target === 'team-hand'), f.one().state, f.one('t5').state], [[], 'cancelled', 'open']);
}));

const threeQueued = (during) => {
  const c = candidateFixture(['green'], { more: [2, 3].map(trunkWork), during: (x, n) => { if (n === 1) during(x); } });
  for (const n of [2, 3]) addMergeTicket(c.f, c.repo, `t${n}`, `tl-${n}`, { mergeWaiting: 'queued' });
  c.queue = (id, round = 0) => c.f.m._queueAutoMerge(c.f.team, id, { ...LANDED, reworkRound: round }, ACCEPT);
  c.behind = (id) => (c.f.one(id).mergeWaitingHold || {}).ticket;
  return c;
};

test('t3027: _restampMergesAhead — a reject of a queued ticket moves the one behind it to the merge that will run before it, also once that ticket is queued again', ahead(async () => {
  const seen = [];
  const c = threeQueued((x) => {
    seen.push(x.behind('t3'));
    verb(x, 'reject', { id: 't2', body: 'again' });
    seen.push(x.behind('t3'), stepOf(x, 't3'));
    x.f.tstore.save(x.f.team.root, x.rows().map((t) => (t.id === 't2' ? { ...t, state: 'done', verdict: 'ACCEPT', mergeWaiting: 'queued' } : t)));
    x.queue('t2', 1);
    x.f.m._restampMergesAhead();
    seen.push(x.behind('t2'), x.behind('t3'));
  });
  c.rows = () => c.f.tstore.load(c.f.team.root);
  for (const id of ['t1', 't2', 't3']) c.queue(id);
  for (let last = null; last !== c.f.m._mergeChain;) { last = c.f.m._mergeChain; await last; }
  assert.deepStrictEqual(seen, ['t2', 't1', "accepted: waiting on t1's merge", 't3', 't1']);
  assert.deepStrictEqual([c.f.landed().length, c.rows().filter((t) => t.mergeWaitingHold || t.mergeWaiting)], [3, []]);
}));

test('t3027: _willMerge — a ticket queued behind a rejected one names the merge before that one', ahead(async () => {
  let named = null;
  const c = threeQueued((x) => {
    verb(x, 'reject', { id: 't2', body: 'no' });
    x.queue('t3');
    named = x.behind('t3');
  });
  for (const id of ['t1', 't2']) c.queue(id);
  for (let last = null; last !== c.f.m._mergeChain;) { last = c.f.m._mergeChain; await last; }
  assert.deepStrictEqual([named, c.f.landed().length, c.f.one('t2').state], ['t1', 2, 'open']);
}));

for (const [what, over] of [['ticket'], ['promotion', { promotion: { staging: 'staging' } }]]) {
  test(`t3027: _restampMergesAhead — a cancelled ${what} under test is no longer named by the ticket behind it`, ahead(async () => {
    const seen = [];
    const c = threeQueued((x) => {
      seen.push(x.behind('t2'));
      x.said = verb(x, 'cancel', { body: 'no' });
      seen.push(stepOf(x, 't2'), x.behind('t3'));
    });
    if (over) c.f.tstore.save(c.f.team.root, c.f.tstore.load(c.f.team.root).map((t) => (t.id === 't1' ? { ...t, ...over } : t)));
    for (const id of ['t1', 't2', 't3']) c.queue(id);
    await c.f.m._mergeChain;
    await c.said;
    assert.deepStrictEqual(seen, ['t1', 'accepted: merge queued', 't2']);
    assert.deepStrictEqual([c.f.landed().length, c.f.one().state], [2, 'cancelled']);
  }));
}

test('t3027: _reverifyHold, _willMerge — a verify of a merge already made is not named as a merge to wait for', ahead(async () => {
  const c = candidateFixture(['green']);
  const chained = [];
  const real = c.f.m._onMergeChain;
  c.f.m._onMergeChain = async (held) => { chained.push(held); };
  await c.f.m._reverifyHold(await testMergeHold().keyFor(c.repo.dir, 'master'), { trigger: 'verify', asked: { team: c.f.team, ticket: { id: 't9' } } });
  c.f.m._onMergeChain = real;
  assert.deepStrictEqual(chained.map((h) => [h.team, h.ticketId]), [['team', 't9']], 'ENTER: the verify went on the chain');
  c.f.m._mergeHeld = chained;
  c.f.tstore.save(c.f.team.root, [{ ...c.f.one(), mergeWaiting: 'queued' }]);
  assert.strictEqual(c.f.m._stampMergeAhead(c.f.team, 't1'), true);
  assert.deepStrictEqual([c.f.one().mergeWaiting, c.f.one().mergeWaitingHold], ['queued', undefined]);
}));

const heldByT9 = async () => {
  const c = twoAccepted({ bootTeams: true });
  const other = testMergeHold();
  assert.strictEqual(other.claim(await other.keyFor(c.repo.dir, 'master'), { ticket: 't9', team: 'other' }, 60000).ok, true);
  await c.accept();
  assert.deepStrictEqual([c.waits(), waitings(c.f).length], [['trunk-held', 'trunk-held'], 2], 'ENTER: the lead was told of both');
  c.relaunch = async () => {
    c.f.m._mergeTrunkHeld = undefined;
    c.f.m._mergeHostHeld = undefined;
    await bootLoop(c.f);
    await c.f.m._mergeChain;
  };
  return c;
};

test('t3027: holdForRestart — a second restart right after the first does not announce a standing hold again', ahead(async () => {
  const c = await heldByT9();
  hostHoldFor(c.f).onWaitEvent({ phase: 'armed', requesters: ['lead'] });
  await c.accept();
  assert.deepStrictEqual([c.waits(), c.f.m._mergeHostHeld.size, stepOf(c, 't2')], [['trunk-held', 'queued'], 2, 'accepted: merge queued'], 'ENTER: both kept for after the restart');
  assert.strictEqual(c.f.one('t2').mergeWaitingHold.parked.ticket, 't9');
  delete c.f.deps.hostHold;
  await c.relaunch();
  assert.deepStrictEqual([c.waits(), waitings(c.f).length], [['trunk-held', 'trunk-held'], 2]);
}));

test('t3034: _stampMergeAhead — a ticket whose place behind another ended reads as queued, not as waiting on a hold it was parked behind before, and a restart does not announce the standing hold again', ahead(async () => {
  const c = await heldByT9();
  c.f.tstore.save(c.f.team.root, c.rows().map(({ mergeWaiting, mergeWaitingHold, ...t }) => (t.id === 't1' ? { ...t, state: 'cancelled' }
    : { ...t, mergeWaiting: 'queued', mergeWaitingHold: { ref: null, ticket: 't1', team: 'team', parked: mergeWaitingHold } })));
  c.f.m._mergeHeld = [];
  assert.strictEqual(c.f.m._stampMergeAhead(c.f.team, 't2'), true);
  assert.deepStrictEqual([c.f.one('t2').mergeWaiting, stepOf(c, 't2')], ['queued', 'accepted: merge queued']);
  await c.relaunch();
  assert.deepStrictEqual([c.f.one('t2').mergeWaiting, 'parked' in c.f.one('t2').mergeWaitingHold, waitings(c.f).length], ['trunk-held', false, 2]);
}));

test('t3034: _finishAccept — a queued ticket its lead merges by hand and accepts is no longer named by the ticket behind it', ahead(async () => {
  const c = candidateFixture(['green'], { more: [2, 3].map(trunkWork) });
  const { f } = c;
  for (const n of [2, 3]) addMergeTicket(f, c.repo, `t${n}`, `tl-${n}`, { mergeWaiting: 'queued' });
  git(c.repo.dir, ['merge', '-q', '--no-ff', '-m', 'by hand', 'tl-2']);
  f.m._mergeHeld = ['t1', 't2', 't3'].map((ticketId) => ({ team: f.team.name, ticketId, of: f.team, candidate: true, landedOn: LANDED }));
  f.m._restampMergesAhead();
  const behind = () => ['t2', 't3'].map((id) => (f.one(id).mergeWaitingHold || {}).ticket);
  assert.deepStrictEqual(behind(), ['t1', 't2'], 'ENTER');
  await f.m._taskAccept(f.m.sessions.get('lead'), f.team, { type: 'task', sub: 'accept', id: 't2', body: '' }, () => {}, () => {});
  assert.strictEqual(f.one('t2').closedOut, true);
  assert.deepStrictEqual(behind(), [undefined, 't1']);
}));

test('t3036: _mergesWaiting — the auto-merge turns of one team and target that have not started, in turn order, and nothing else on the chain', ahead.alone(async () => {
  const c = candidateFixture(['green'], { more: [2, 3, 4].map(trunkWork) });
  const { m, team } = c.f;
  for (const n of [2, 3, 4]) addMergeTicket(c.f, c.repo, `t${n}`, `tl-${n}`, n === 4 ? { staging: 'stage-1' } : {});
  let seat = null;
  let endMerge = null;
  let endCheck = null;
  m._autoMergeTicket = (...a) => { seat = a[5]; return new Promise((r) => { endMerge = r; }); };
  const on = (round) => ({ ...LANDED, reviewRound: round, reworkRound: 0 });
  const waiting = async (target = 'master', of = team) => (await m._mergesWaiting(of, target)).map((w) => [w.ticketId, w.landedOn.reviewRound, Object.keys(w).length]);
  assert.deepStrictEqual(await waiting(), [], 'nothing was ever queued');
  const beta = { ...team, name: 'beta' };
  const turns = [
    m._queueAutoMerge(team, 't1', on(1), ACCEPT),
    m._onMergeChain({ team: team.name, check: true, branch: 'master', sha: null }, 'staging check', () => new Promise((r) => { endCheck = r; })),
    m._queueAutoMerge(team, 't3', on(3), ACCEPT),
    m._onMergeChain({ team: team.name, ticketId: 't2', verify: true }, 'verify', () => {}),
    m._onMergeChain({ team: team.name, ticketId: 't2' }, 'merge hold check', () => {}),
    m._queueAutoMerge(team, 't4', on(4), ACCEPT),
    m._queueAutoMerge(beta, 't2', on(5), ACCEPT),
    m._queueAutoMerge(team, 't2', on(2), ACCEPT),
  ];
  while (!endMerge) await new Promise(setImmediate);
  const rest = [['t3', 3, 2], ['t2', 2, 2]];
  assert.deepStrictEqual([await waiting(), await waiting('stage-1'), await waiting('master', beta)], [rest, [['t4', 4, 2]], [['t2', 5, 2]]]);
  assert.deepStrictEqual([m._mergeHeld[0].ticketId, m._mergeHeld.length], ['t1', 8], 'ENTER: the running merge is on the chain and not listed');
  m._endMergeTurn(seat, true);
  m._takeMergeTurn(seat, 'the next ask of the test runner for t1');
  while (!endCheck) await new Promise(setImmediate);
  assert.deepStrictEqual([m._mergeHeld.at(-1).ticketId, await waiting()], ['t1', rest], 'a merge that comes back to the chain has started');
  m._autoMergeTicket = async () => {};
  endMerge();
  endCheck();
  await Promise.all(turns);
  assert.deepStrictEqual(await waiting(), []);
}));
