'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { git, holdOf, commitOnBranch, bootLoop, plantLock, clearLock } = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture, isCandidate } = require('./lib/merge-candidate-fixture');
const realGit = require('../git-worktree');

const STOPPED = new Promise(() => {});
const settled = () => new Promise((r) => setImmediate(r));

async function until(ready) {
  for (let i = 0; i < 4000; i += 1) {
    if (ready()) return;
    await settled();
    await realGit.git(process.cwd(), ['--version']);
  }
  assert.fail('ENTER: the app never reached the point where it stops');
}

async function stopped(at, over = {}) {
  let there = false;
  const stop = () => { there = true; return STOPPED; };
  let live = true;
  const { suites = ['green'], during = () => {}, ...rest } = over;
  const c = candidateFixture(suites, {
    bootTeams: true,
    ticketOver: { verdict: 'ACCEPT', mustFix: null, reviewRound: 1 },
    during: (x, n) => { if (at !== 'suite' || !live) during(x, n); },
    gitOver: {
      publishMergeCandidate: async (o) => {
        c.published.push(o);
        if (live && at === 'tested') return stop();
        const r = await realGit.publishMergeCandidate(o);
        return live && at === 'published' ? stop() : r;
      },
    },
    ...rest,
  });
  const { m } = c.f;
  const real = { suite: m._runCandidateSuite, settle: m._settleLandedMerge };
  if (at === 'suite') m._runCandidateSuite = stop;
  if (at === 'landed') m._settleLandedMerge = stop;
  c.run();
  await until(() => there);
  live = false;
  Object.assign(m, { _runCandidateSuite: real.suite, _settleLandedMerge: real.settle, _mergeChain: undefined, _mergePending: 0, _mergeHeld: [] });
  c.runsBefore = c.runs.length;
  c.publishedBefore = c.published.length;
  c.patch = (p) => c.f.tstore.save(c.f.team.root, [{ ...c.f.one(), ...p }]);
  c.boot = async () => {
    await bootLoop(c.f);
    for (let last = null; last !== m._mergeChain;) { last = m._mergeChain; await last; }
  };
  c.again = () => [c.runs.length - c.runsBefore, c.published.length - c.publishedBefore];
  c.ownerFile = async (dir) => realGit.candidateOwnerFile({ repoTop: c.repo.dir, dir });
  c.scratchDir = `${c.repo.dir}-merge-candidate-t1`;
  return c;
}

const noAlarm = (c) => {
  assert.strictEqual(holdOf(c.repo), null);
  assert.deepStrictEqual([c.f.one().mergeError, c.f.one().mergeHold, c.f.esc().length], [undefined, undefined, 0]);
  const said = c.f.gated.map((g) => g.body).join('\n');
  assert.doesNotMatch(said, /unverified|revert/i);
};

const closedAt = (c, sha) => {
  assert.strictEqual(c.f.masterHead(), sha);
  assert.deepStrictEqual([c.f.one().closedOut, c.f.one().mergeWaiting, c.f.landed().length], [true, undefined, 1]);
  assert.strictEqual(git(c.repo.dir, ['log', '--merges', '--format=%H', 'master']), sha, 'one merge, made once');
};

for (const [at, landedAt] of [['published', false], ['landed', true]]) {
  test(`t3018: _requeueOneWaiting — a tested merge ${at} and not closed out is closed out at boot (_recoverMergeCandidate), with no suite, no second merge, no "unverified", no revert and no hold`, async () => {
    const c = await stopped(at);
    const { sha } = c.built[0];
    const row = c.f.one();
    assert.deepStrictEqual([c.f.masterHead(), row.closedOut, row.mergeWaiting, !!row.mergeCandidate.landedAt], [sha, undefined, 'testing-candidate', landedAt], 'ENTER: on the trunk, not closed out');
    await c.boot();
    closedAt(c, sha);
    assert.deepStrictEqual(c.again(), [0, 0]);
    noAlarm(c);
    assert.match(c.f.landed()[0].body, /after a restart/);
    assert.ok(c.f.one().mergeCandidate.landedAt >= c.f.one().mergeCandidate.startedAt);
  });
}

test('t3018: _requeueOneWaiting — a landed candidate row found at queued is closed out too, not escalated as an unverified merge', async () => {
  const c = await stopped('landed');
  c.patch({ mergeWaiting: 'queued' });
  await c.boot();
  closedAt(c, c.built[0].sha);
  noAlarm(c);
});

test('t3018: a merge closed out without a restart says nothing about one', async () => {
  const c = candidateFixture(['green']);
  await c.run();
  assert.strictEqual(c.f.landed().length, 1);
  assert.doesNotMatch(c.f.landed()[0].body, /restart/);
});

test('t3018: _resumeOrphanedVerify leaves a published candidate ticket to the merge recovery', async () => {
  const c = await stopped('published');
  c.patch({ loopStep: 'verify' });
  const ran = [];
  c.f.m._runTicketLoop = (team, id) => { ran.push(id); };
  c.f.m._resumeOrphanedVerify(c.f.team);
  assert.deepStrictEqual(ran, []);
  c.patch({ mergeCandidate: undefined });
  c.f.m._resumeOrphanedVerify(c.f.team);
  assert.deepStrictEqual(ran, ['t1'], 'ENTER: without the record the same row is resumed');
});

test('t3018: _settleCandidateAtBoot — a green that was recorded and not published is published at boot while the trunk is still its base', async () => {
  const c = await stopped('tested');
  assert.deepStrictEqual([c.f.masterHead(), c.f.one().mergeCandidate.sha], [c.before, c.built[0].sha], 'ENTER: tested, not published');
  await c.boot();
  closedAt(c, c.built[0].sha);
  assert.deepStrictEqual([c.again(), c.built.length], [[0, 1], 1], 'published once, never tested again');
  noAlarm(c);
  assert.match(c.f.landed()[0].body, /after a restart/);
});

test('t3018: a recorded green whose trunk moved is discarded and built and tested again, as one rebuild', async () => {
  const c = await stopped('tested');
  const moved = c.operatorCommit('hotfix.txt');
  await c.boot();
  assert.deepStrictEqual([c.built.length, c.built[1].base, c.runs.length - c.runsBefore], [2, moved, 1]);
  closedAt(c, c.built[1].sha);
  assert.strictEqual(c.f.one().mergeCandidate.rebuilds, 1);
  noAlarm(c);
});

test('t3018: the rebuilds made before the restart count: at the cap a moved trunk ends with the lead told', async () => {
  const c = await stopped('tested');
  c.patch({ mergeCandidate: { ...c.f.one().mergeCandidate, rebuilds: 3 } });
  const moved = c.operatorCommit('hotfix.txt');
  await c.boot();
  assert.deepStrictEqual([c.built.length, c.f.masterHead(), c.f.one().mergeError, c.f.one().mergeWaiting], [1, moved, 'trunk-moved', undefined]);
  assert.match(c.f.esc()[0].body, /built and tested 4 times/);
});

test('t3018: the rebuild counted at boot survives a wait for a suite in the root checkout', async (t) => {
  const c = await stopped('tested', { during: (x, n) => x.operatorCommit(`again-${n}.txt`) });
  c.operatorCommit('hotfix.txt');
  plantLock(c.repo);
  t.after(() => clearLock(c.repo));
  await c.boot();
  assert.strictEqual(c.f.one().mergeWaiting, 'suite-in-flight', 'ENTER: it waits');
  clearLock(c.repo);
  await c.retries.drain();
  assert.strictEqual(c.built.length, 4, 'the first, and three rebuilds');
  assert.match(c.f.esc()[0].body, /merge: trunk-moved/);
});

test('t3018: _requeueMergeAtBoot — a suite cut short by the restart starts again from the build, over the scratch checkout it left, and the ACCEPT stands', async () => {
  const c = await stopped('suite');
  assert.deepStrictEqual([c.scratch(), c.f.one().mergeCandidate, c.f.one().mergeWaiting], [[2, 1], undefined, 'testing-candidate'], 'ENTER: mid-suite, checkout left');
  await c.boot();
  assert.deepStrictEqual([c.built.length, c.candidateRuns().length, c.f.one().verdict], [2, 1, 'ACCEPT']);
  closedAt(c, c.built[1].sha);
  assert.deepStrictEqual(c.scratch(), [1, 0]);
  noAlarm(c);
});

for (const [what, patch] of [
  ['rejected', { state: 'open', reworkRound: 1 }],
  ['cancelled', { state: 'cancelled' }],
]) {
  test(`t3018: _discardStaleCandidate — a ticket ${what} before the restart has its candidate discarded and nothing merged`, async () => {
    const c = await stopped('tested');
    c.patch(patch);
    await c.boot();
    assert.deepStrictEqual([c.f.masterHead(), c.again(), c.built.length], [c.before, [0, 0], 1]);
    assert.deepStrictEqual([c.f.one().state, 'mergeCandidate' in c.f.one(), c.f.one().mergeWaiting, c.f.landed().length], [patch.state, false, undefined, 0]);
    noAlarm(c);
  });
}

test('t3018: a branch that moved after the review is not published at boot: the candidate is discarded and the lead is told', async () => {
  const c = await stopped('tested');
  commitOnBranch(c.repo.dir, 'tl-1', 'later.txt', 'later\n');
  await c.boot();
  assert.deepStrictEqual([c.f.masterHead(), c.f.one().mergeError, 'mergeCandidate' in c.f.one(), c.f.landed().length, holdOf(c.repo)], [c.before, 'moved', false, 0, null]);
  assert.match(c.f.esc()[0].body, /merge: moved/);
});

test('t3018: a candidate of an earlier round is discarded and the ticket enters the lane again', async () => {
  const c = await stopped('tested');
  c.patch({ reworkRound: 2, mergeCandidate: { ...c.f.one().mergeCandidate, landedOn: { reviewRound: 1, reworkRound: 1 } } });
  await c.boot();
  assert.strictEqual(c.built.length, 2);
  closedAt(c, c.built[1].sha);
});

const oddRecord = (what, at, change, says) => test(`t3018: a record that does not match the repository (${what}) merges nothing and escalates with its fields`, async () => {
  const c = await stopped(at);
  const head = c.f.masterHead();
  change(c, (p) => c.patch({ mergeCandidate: { ...c.f.one().mergeCandidate, ...p } }));
  const trunk = c.f.masterHead();
  await c.boot();
  assert.deepStrictEqual([c.f.masterHead(), c.again(), c.f.landed().length, holdOf(c.repo)], [trunk, [0, 0], 0, null]);
  assert.deepStrictEqual([c.f.one().mergeError, c.f.one().mergeWaiting, c.f.one().closedOut], ['candidate-record', undefined, undefined]);
  assert.strictEqual(c.f.esc().length, 1);
  const { body } = c.f.esc()[0];
  assert.match(body, says);
  assert.ok(body.includes(`"base":"${c.before}"`) && body.includes('"branch":"tl-1"'), body);
  assert.doesNotMatch(body, /git revert|revert -m/);
  assert.ok(head);
});
oddRecord('the trunk contains the commit with another tree', 'published', (c, put) => put({ tree: 'f'.repeat(40) }), /not the tested f{40}, and it is on master/);
oddRecord('missing fields', 'tested', (c, put) => put({ tree: undefined, suite: undefined }), /it lacks tree, a passing suite result/);
oddRecord('published, then taken off the trunk', 'landed', (c) => git(c.repo.dir, ['reset', '-q', '--hard', c.before]), /master does not contain it/);

for (const mergeWaiting of ['queued', 'testing-candidate']) test(`t3018: a candidate-lane ticket at ${mergeWaiting} with no record, whose branch is already on the trunk, is told as already merged: not unverified, not dropped`, async () => {
  const c = await stopped('suite');
  c.patch({ mergeWaiting });
  git(c.repo.dir, ['merge', '-q', '--no-ff', '-m', 'by hand', 'tl-1']);
  const head = c.f.masterHead();
  await c.boot();
  assert.deepStrictEqual([c.f.masterHead(), holdOf(c.repo), c.f.one().mergeError], [head, null, 'merge']);
  assert.match(c.f.esc()[0].body, /already-merged/);
  assert.doesNotMatch(c.f.esc()[0].body, /unverified|revert/i);
});

test('t3018: _sweepMergeCandidates — boot removes leftover candidate checkouts of this repository, and leaves a live owner\'s, a branch worktree and look-alike directories alone', async () => {
  const c = await stopped('landed');
  const { dir } = c.repo;
  const at = (leaf) => path.join(path.dirname(dir), `${path.basename(dir)}-${leaf}`);
  const add = (leaf, ...how) => { git(dir, ['worktree', 'add', '-q', ...how, at(leaf), 'master']); return at(leaf); };
  const gone = [add('merge-candidate-t7', '--detach'), add('candidate-Ab12Cd', '--detach'), path.join(dir, '.clodex-wt', 'merge-candidate-t8')];
  git(dir, ['worktree', 'add', '-q', '--detach', gone[2], 'master']);
  const owned = add('merge-candidate-t9', '--detach');
  const owner = await c.ownerFile(owned);
  fs.mkdirSync(path.dirname(owner), { recursive: true });
  fs.writeFileSync(owner, JSON.stringify({ owner: { host: 'another-mac', hostId: 'x', pid: 1, instance: 'y', deadline: Date.now() + 3_600_000 } }));
  const dead = add('merge-candidate-t10', '--detach');
  gone.push(dead);
  fs.writeFileSync(await c.ownerFile(dead), JSON.stringify({ owner: { host: 'another-mac', hostId: 'x', pid: 1, instance: 'y', deadline: Date.now() - 1 } }));
  const kept = [owned, add('merge-candidate-branch', '-b', 'hand'), add('candidate-of-mine', '--detach'), at('merge-candidate-plain'), at('merge-candidate-other')];
  fs.mkdirSync(kept[3]);
  fs.writeFileSync(path.join(kept[3], 'notes.txt'), 'mine\n');
  git(path.dirname(dir), ['init', '-q', kept[4]]);
  await c.boot();
  assert.deepStrictEqual(gone.map((d) => fs.existsSync(d)), [false, false, false, false]);
  assert.deepStrictEqual(kept.map((d) => fs.existsSync(d)), [true, true, true, true, true]);
  assert.strictEqual(fs.existsSync(await c.ownerFile(dead)), false);
  const listed = git(dir, ['worktree', 'list', '--porcelain']);
  assert.ok(gone.every((d) => !listed.includes(`${path.basename(d)}\n`)) && listed.includes(path.basename(owned)), listed);
});

test('t3018: a candidate run records its owner before the build and clears it with the checkout', async () => {
  const seen = [];
  const c = candidateFixture(['green'], {
    gitOver: {
      buildMergeCandidate: async (o) => {
        const file = await realGit.candidateOwnerFile(o);
        seen.push(file, JSON.parse(fs.readFileSync(file, 'utf8')).owner.pid);
        const r = await realGit.buildMergeCandidate(o);
        fs.mkdirSync(path.join(r.dir, 'scripts'), { recursive: true });
        fs.writeFileSync(path.join(r.dir, 'scripts', 'run-tests.js'), 'console.log("TOTALS: 1 pass, 0 fail, 1 tests");\n');
        return r;
      },
    },
  });
  await c.run();
  assert.strictEqual(seen[1], process.pid);
  assert.ok(isCandidate(c.runs[0].cwd));
  assert.strictEqual(fs.existsSync(seen[0]), false);
});

test('t3018: inFlightMerges — a candidate run is listed as testing its merge, a post-lane one by its post-merge suite', async () => {
  const lines = {};
  for (const lane of ['candidate', 'post']) {
    const c = candidateFixture(['green'], { lane });
    const real = c.f.m._runTicketSuite;
    c.f.m._runTicketSuite = function run(...a) { lines[lane] = this.inFlightRestartHolds(); return real.apply(this, a); };
    await c.f.m._queueAutoMerge(c.f.team, 't1', { verdict: 'ACCEPT', mustFix: null, reviewRound: 1 }, 'VERDICT: ACCEPT\n\nMUST-FIX\n(none)\n');
  }
  assert.deepStrictEqual(lines, { candidate: ['ticket t1 auto-merge, testing its merge (team team)'], post: ['ticket t1 auto-merge and its post-merge suite (team team)'] });
});
