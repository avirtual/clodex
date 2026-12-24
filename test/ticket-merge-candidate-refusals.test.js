'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { git, holdOf, plantLock, clearLock, hostHoldFor } = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture } = require('./lib/merge-candidate-fixture');
const { testMergeHold } = require('./lib/merge-hold-fixture');

const untouched = (c, head = c.before) => {
  assert.strictEqual(c.f.masterHead(), head, 'the trunk did not move');
  assert.deepStrictEqual([holdOf(c.repo), c.f.landed().length, c.f.one().closedOut, c.f.one().mergeWaiting], [null, 0, undefined, undefined]);
  assert.deepStrictEqual(c.scratch(), [1, 0], 'no scratch checkout is left');
};
const escalated = (c, step) => {
  assert.strictEqual(c.f.esc().length, 1);
  const { body } = c.f.esc()[0];
  assert.ok(body.includes(`the loop stopped at: merge: ${step}`), body);
  assert.strictEqual(c.f.one().mergeError, step);
  return body;
};

test('t3016: a trunk that moved during the run discards the green, and the merge is built and tested again on the new tip', async () => {
  let moved = null;
  const c = candidateFixture(['green'], { during: (x, n) => { if (n === 1) moved = x.operatorCommit('hotfix.txt'); } });
  await c.run();
  assert.deepStrictEqual(c.built.map((b) => b.base), [c.before, moved]);
  assert.deepStrictEqual(c.candidateRuns().map((r) => r.head), c.built.map((b) => b.sha), 'each candidate had its own suite');
  assert.deepStrictEqual(c.published.map((p) => [p.base, p.sha]), c.built.map((b) => [b.base, b.sha]));
  assert.strictEqual(c.f.masterHead(), c.built[1].sha);
  assert.deepStrictEqual([c.f.one().closedOut, c.f.one().mergeCandidate.base, c.f.esc().length, c.scratch()], [true, moved, 0, [1, 0]]);
});

test('t3016: the green of a discarded candidate is never carried over: red on the new tip merges nothing', async () => {
  const c = candidateFixture(['green', 'red', 'red'], { during: (x, n) => { if (n === 1) x.operatorCommit('hotfix.txt'); } });
  await c.run();
  assert.deepStrictEqual([c.candidateRuns().length, c.published.length, c.f.one().state], [3, 1, 'open']);
  untouched(c, c.published[0] && git(c.repo.dir, ['rev-parse', 'master']));
  assert.strictEqual(git(c.repo.dir, ['log', '-1', '--format=%s', 'master']), 'operator: hotfix.txt');
});

test('t3016: _candidateNotPublished — a trunk that moves every time ends after three rebuilds, with the lead told', async () => {
  const c = candidateFixture(['green'], { during: (x, n) => x.operatorCommit(`hotfix-${n}.txt`) });
  await c.run();
  assert.strictEqual(c.built.length, 4);
  assert.match(escalated(c, 'trunk-moved'), /built and tested 4 times .*\n.*the loop will NOT retry: 3 rebuilds is its limit/);
  assert.strictEqual(c.f.one().mergeCandidate, undefined);
  untouched(c, git(c.repo.dir, ['rev-parse', 'master']));
  assert.strictEqual(git(c.repo.dir, ['log', '--merges', '--format=%H', 'master']), '');
});

for (const [code, act] of [
  ['dirty', (c) => fs.writeFileSync(path.join(c.repo.dir, 'base.txt'), 'edited\n')],
  ['not-on-trunk', (c) => git(c.repo.dir, ['checkout', '-q', '-b', 'elsewhere'])],
]) {
  test(`t3016: _publishMergeCandidate — a root checkout found ${code} at the publish merges nothing and tells the lead the code`, async () => {
    const c = candidateFixture(['green'], { during: act });
    await c.run();
    const body = escalated(c, code);
    assert.ok(body.includes(`was not published (${code})`) && body.includes(`merge --ff-only ${c.built[0].sha}`) && body.includes('nothing was merged'), body);
    assert.deepStrictEqual([c.built.length, c.f.one().mergeCandidate], [1, undefined]);
    untouched(c);
  });
}

test('t3016: _sendBackBySuite — red twice on a shared test sends the ticket back to its hand by the suite, with the trunk unchanged', async () => {
  const c = candidateFixture(['red', 'redpart']);
  await c.run();
  untouched(c);
  const row = c.f.one();
  assert.deepStrictEqual([row.state, row.reworkRound, row.sentBackBy, row.mergeError, row.mergeCandidate, c.published.length, c.f.esc().length], ['open', 1, 'suite', undefined, undefined, 0, 0]);
  assert.strictEqual(row.events.filter((e) => e.kind === 'reject')[0].cause, 'sent back by the suite');
  const { body } = c.f.gated.find((g) => g.target === 'team-hand');
  assert.match(body, /sent back by the suite: the full suite FAILS on the would-be merge of tl-1 onto master/);
  assert.match(body, /FAILING in both runs: and this one too\n/);
  const file = /FULL OUTPUT \(assertion text, diff and stack\): (\S+)/.exec(body)[1];
  assert.match(fs.readFileSync(file, 'utf8'), new RegExp(`# head:  tl-1 merged onto master as ${c.built[0].sha.slice(0, 12)}[\\s\\S]*and this one too`));
  assert.ok(c.f.gated.some((g) => g.target === 'lead' && /REJECTED by the loop/.test(g.body)));
});

test('t3016: the next review scope says the suite sent it back, until the lead rejects it himself', async () => {
  const c = candidateFixture(['red']);
  await c.run();
  const { m, team, tstore } = c.f;
  const scopes = [];
  m._handleTeamReview = (s, scope) => { scopes.push(scope); };
  const scopeOf = async () => {
    await m._spawnTicketReview(team, 't1', '/tmp/x.diff', null, { target: 'master' });
    return scopes.pop();
  };
  tstore.save(team.root, [{ ...c.f.one(), state: 'done', verdict: 'ACCEPT', reviewRound: 1 }]);
  assert.match(await scopeOf(), /it was then sent back by the suite/);
  m._taskReject(m.sessions.get('lead'), team, { type: 'task', sub: 'reject', id: 't1', body: 'one more thing' }, () => {});
  assert.deepStrictEqual([c.f.one().reworkRound, c.f.one().sentBackBy], [2, undefined]);
});

for (const [what, suites, code, runs, says, over] of [
  ['two reds that share no test', ['red', 'redother'], 'red-then-other', 2, /run 1: 3\/5 passing.*Run 2: 4\/5 passing, 1 failing \(exit 1\), FAILING: something else/],
  ['a red, then no totals', ['red', 'crash'], 'no-totals', 2, /run 1: .*Run 2: the runner printed no "TOTALS/],
  ['no totals', ['crash'], 'no-totals', 1, /the runner printed no "TOTALS/],
  ['exit 0 with no output', ['silent'], 'no-totals', 1, /the runner printed no "TOTALS/],
  ['zero tests', ['zero'], 'zero-tests', 1, /ZERO tests/],
  ['a timeout', ['hang'], 'timeout', 1, /did not finish within 400ms/, { extraDeps: { ticketSuiteTimeoutMs: 400 } }],
  ['a runner killed after its totals', ['redThenKilled'], 'error', 1, /./],
  ['no failing test but a failing exit', ['exitOnly'], 'red-unattributed', 1, /exit 1/],
  ['a slow gate that trips twice', ['slowgate'], 'slow-only', 2, /exit 1/],
  ['a scratch checkout the suite moved', ['greenMoves'], 'head-moved', 1, /5\/5 passing/],
]) {
  test(`t3016: ${what} publishes nothing and goes to the lead as ${code}`, async () => {
    const c = candidateFixture(suites, over);
    await c.run();
    const body = escalated(c, 'candidate-undecided');
    assert.ok(body.includes(`did not decide (${code})`), body);
    assert.match(body, says);
    assert.deepStrictEqual([c.candidateRuns().length, c.published.length, c.f.one().state, c.f.one().mergeCandidate], [runs, 0, 'done', undefined]);
    untouched(c);
  });
}

test('t3016: a ticket rejected, cancelled or re-tipped during the run is not merged', async () => {
  for (const [what, act, step] of [
    ['rejected', (c) => c.f.m._taskReject(c.f.m.sessions.get('lead'), c.f.team, { type: 'task', sub: 'reject', id: 't1', body: 'not yet' }, () => {}), null],
    ['cancelled', (c) => c.f.tstore.save(c.f.team.root, [{ ...c.f.one(), state: 'cancelled' }]), null],
    ['re-tipped', (c) => git(c.repo.dir, ['branch', '-f', 'tl-1', git(c.repo.dir, ['commit-tree', '-p', 'tl-1', '-m', 'late', 'tl-1^{tree}'])]), 'moved'],
  ]) {
    const c = candidateFixture(['green'], { during: act });
    await c.run();
    assert.deepStrictEqual([c.candidateRuns().length, c.published.length, c.f.one().mergeCandidate], [1, 0, undefined], what);
    untouched(c);
    if (step) escalated(c, step); else assert.strictEqual(c.f.esc().length, 0, what);
  }
});

test('t3016: _testMergeCandidate — a branch that conflicts, a build that throws and a suite that throws merge nothing and leave no scratch checkout', async () => {
  const conflict = candidateFixture(['green']);
  fs.writeFileSync(path.join(conflict.repo.dir, 'work.txt'), 'other work\n');
  git(conflict.repo.dir, ['add', 'work.txt']);
  git(conflict.repo.dir, ['commit', '-q', '-m', 'other']);
  const head = conflict.f.masterHead();
  await conflict.run();
  assert.match(escalated(conflict, 'merge'), /CONFLICT[\s\S]*the root checkout was not touched/);
  untouched(conflict, head);

  const thrown = candidateFixture(['green']);
  const real = thrown.f.m._linkSetupPaths;
  thrown.f.m._linkSetupPaths = () => { thrown.f.m._linkSetupPaths = real; throw new Error('no links today'); };
  await thrown.run();
  assert.match(escalated(thrown, 'unexpected'), /no links today[\s\S]*nothing was merged/);
  untouched(thrown);

  const suite = candidateFixture(['green']);
  suite.f.m._runTicketSuite = async () => { throw new Error('no spawn today'); };
  await suite.run();
  assert.match(escalated(suite, 'candidate-undecided'), /the run threw: no spawn today/);
  untouched(suite);
});

test('t3016: no merge is published when its record cannot be saved', async () => {
  const c = candidateFixture(['green']);
  c.f.m._stampMergeCandidate = () => false;
  await c.run();
  assert.match(escalated(c, 'candidate'), /could not be recorded on the ticket/);
  assert.strictEqual(c.published.length, 0);
  untouched(c);
});

test('t3016: a commit made right after the fast-forward still settles the tested merge as landed', async () => {
  const c = candidateFixture(['green'], { gitOver: { publishMergeCandidate: async (o) => {
    await require('../git-worktree').publishMergeCandidate(o);
    const head = c.operatorCommit('after.txt');
    return { ok: false, code: 'head-mismatch', error: 'moved on', head };
  } } });
  await c.run();
  assert.deepStrictEqual([c.f.one().closedOut, c.f.landed().length, c.f.esc().length], [true, 1, 0]);
});

test('t3016: a suite running in the root checkout at the publish discards the candidate; one running in another tree does not', async () => {
  const mine = candidateFixture(['green'], { during: (x, n) => {
    if (n === 1) plantLock(x.repo); else clearLock(x.repo);
  } });
  await mine.run();
  assert.deepStrictEqual([mine.built.length, mine.published.length, mine.f.one().closedOut], [2, 1, true]);

  const other = candidateFixture(['green'], { during: (x) => {
    plantLock(x.repo);
    fs.writeFileSync(path.join(x.repo.dir, '.test-digest.lock', 'tree'), path.join(x.repo.dir, 'wt'));
  } });
  await other.run();
  assert.deepStrictEqual([other.built.length, other.f.one().closedOut], [1, true]);
});

test('t3016: a merge hold another merge took during the run parks this one behind it', async () => {
  const other = testMergeHold();
  let key = null;
  const c = candidateFixture(['green']);
  key = await other.keyFor(c.repo.dir, 'master');
  const real = c.f.m._runCandidateSuite;
  c.f.m._runCandidateSuite = async function (...a) {
    const r = await real.apply(this, a);
    assert.strictEqual(other.claim(key, { ticket: 't9', team: 'other' }, 60000).ok, true);
    return r;
  };
  await c.run();
  assert.deepStrictEqual([c.f.masterHead(), c.published.length, c.built.length, c.f.one().mergeWaiting, c.f.one().mergeCandidate, c.scratch()], [c.before, 0, 1, 'trunk-held', undefined, [1, 0]]);
});

test('t3016: a restart that starts waiting after the first red leaves the merge queued for after it', async () => {
  const c = candidateFixture(['red'], { during: ({ f }) => hostHoldFor(f).onWaitEvent({ phase: 'armed', requesters: ['lead'] }) });
  await c.run();
  assert.deepStrictEqual([c.candidateRuns().length, c.f.masterHead(), c.f.one().state, c.f.one().mergeWaiting, c.f.m._mergeHostHeld.size, c.scratch()], [1, c.before, 'done', 'queued', 1, [1, 0]]);
});

test('t3016: a restart hold that ends while the scratch checkout is being removed does not strand the merge', async () => {
  const ended = [];
  let hold = null;
  const c = candidateFixture(['red', 'green'], {
    during: ({ f }, n) => {
      if (n === 1) (hold = hostHoldFor(f)).onWaitEvent({ phase: 'armed', requesters: ['lead'] });
    },
    gitOver: { removeMergeCandidate: async (o) => {
      const r = await require('../git-worktree').removeMergeCandidate(o);
      if (hold && hold.active()) {
        hold.onWaitEvent({ phase: 'dropped', requesters: ['lead'] });
        ended.push(!hold.active());
      }
      return r;
    } },
  });
  await c.run();
  await c.f.m._mergeChain;
  assert.deepStrictEqual(ended, [true], 'ENTER: the hold ended during a removal');
  assert.deepStrictEqual([c.built.length, c.f.masterHead(), c.f.one().closedOut, c.f.one().mergeWaiting, c.f.esc().length], [2, (c.built[1] || {}).sha, true, undefined, 0]);
  assert.strictEqual((c.f.m._mergeHostHeld || new Map()).size, 0);
  assert.deepStrictEqual(c.scratch(), [1, 0]);
});

test('t3022: the rebuild count is on the ticket while a rebuild is tested, and a wait behind a merge hold neither spends nor resets it', async () => {
  const other = testMergeHold();
  const seen = [];
  let key = null;
  const c = candidateFixture(['green'], { during: (x, n) => {
    seen.push(x.f.one().mergeCandidate);
    if (n !== 2) x.operatorCommit(`hotfix-${n}.txt`);
    else assert.strictEqual(other.claim(key, { ticket: 't9', team: 'other' }, 60000).ok, true);
  } });
  key = await other.keyFor(c.repo.dir, 'master');
  await c.run();
  assert.deepStrictEqual([c.f.one().mergeWaiting, c.f.one().mergeCandidate, c.built.length], ['trunk-held', { rebuilds: 1 }, 2], 'ENTER: parked behind the hold');
  other.release(key, { how: 'override' });
  await c.retries.drain();
  assert.deepStrictEqual(seen, [undefined, { rebuilds: 1 }, { rebuilds: 1 }, { rebuilds: 2 }, { rebuilds: 3 }]);
  assert.match(escalated(c, 'trunk-moved'), /built and tested 4 times/);
  assert.strictEqual('mergeCandidate' in c.f.one(), false);
});

test('t3022: a rebuild whose suite does not decide leaves no rebuild count on the ticket', async () => {
  const c = candidateFixture(['green', 'crash'], { during: (x, n) => { if (n === 1) x.operatorCommit('hotfix.txt'); } });
  await c.run();
  assert.strictEqual(c.built.length, 2, 'ENTER: it was rebuilt');
  escalated(c, 'candidate-undecided');
  assert.strictEqual('mergeCandidate' in c.f.one(), false);
});
