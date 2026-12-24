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
  const { suites = ['green'], during = () => {}, hooks = {}, ...rest } = over;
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
      ...hooks,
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

const ownerRecord = (deadline) => JSON.stringify({ owner: { host: 'another-mac', hostId: 'x', pid: 1, instance: 'y', deadline } });
const LIVE = ownerRecord(Date.now() + 3_600_000);
const DEAD = ownerRecord(Date.now() - 1);
async function owned(c, dir, text) {
  const file = await c.ownerFile(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
const infos = (c, re) => c.f.logs.filter((l) => re.test(l.msg));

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

for (const mergeWaiting of ['queued', 'testing-candidate', 'suite-in-flight', 'trunk-held']) test(`t3018: a candidate-lane ticket at ${mergeWaiting} with no record, whose branch is already on the trunk, is told as already merged: not unverified, not dropped`, async () => {
  const c = await stopped('suite');
  c.patch({ mergeWaiting });
  git(c.repo.dir, ['merge', '-q', '--no-ff', '-m', 'by hand', 'tl-1']);
  const head = c.f.masterHead();
  await c.boot();
  assert.deepStrictEqual([c.f.masterHead(), holdOf(c.repo), c.f.one().mergeError], [head, null, 'merge']);
  assert.match(c.f.esc()[0].body, /already-merged/);
  assert.doesNotMatch(c.f.esc()[0].body, /unverified|revert/i);
});

test('t3022: _sweepMergeCandidates, _candidateOwner — boot removes only a registered checkout with the loop\'s own name and an owner record that names no live process', async () => {
  const c = await stopped('landed');
  const { dir } = c.repo;
  const at = (leaf) => path.join(path.dirname(dir), `${path.basename(dir)}-${leaf}`);
  const add = (where, ...how) => {
    git(dir, ['worktree', 'add', '-q', ...(how.length ? how : ['--detach']), where, 'master']);
    fs.writeFileSync(path.join(where, 'notes.txt'), 'not committed\n');
    return where;
  };
  const gone = [add(at('merge-candidate-t7')), add(path.join(dir, '.clodex-wt', 'merge-candidate-t8'))];
  const kept = {
    'a review checkout': add(at('candidate-review')),
    'six letters': add(at('candidate-Ab12Cd')),
    'a name of his own': add(at('merge-candidate-mine')),
    'the loop\'s name, no owner record': add(at('merge-candidate-t11')),
    'a live owner': add(at('merge-candidate-t9')),
    'an owner record that cannot be read': add(at('merge-candidate-t12')),
    'a dead owner, another name': add(at('merge-candidate-t7b')),
    'a dead owner, in the root, another name': add(path.join(dir, '.clodex-wt', 'merge-candidate-mine')),
    'a dead owner, on a branch': add(at('merge-candidate-t13'), '-b', 'hand'),
    'a dead owner, not a worktree': at('merge-candidate-t14'),
    'a dead owner, another repository': at('merge-candidate-t15'),
  };
  git(path.dirname(dir), ['init', '-q', kept['a dead owner, another repository']]);
  fs.mkdirSync(kept['a dead owner, not a worktree']);
  for (const k of ['not a worktree', 'another repository']) fs.writeFileSync(path.join(kept[`a dead owner, ${k}`], 'notes.txt'), 'mine\n');
  for (const d of [...gone, ...Object.keys(kept).filter((k) => k.startsWith('a dead owner')).map((k) => kept[k])]) await owned(c, d, DEAD);
  await owned(c, kept['a live owner'], LIVE);
  await owned(c, kept['an owner record that cannot be read'], '{"owner"');
  await c.boot();
  assert.deepStrictEqual(Object.keys(kept).filter((k) => !fs.existsSync(path.join(kept[k], 'notes.txt'))), []);
  assert.deepStrictEqual(gone.map((d) => fs.existsSync(d)), [false, false]);
  assert.deepStrictEqual(await Promise.all(gone.map(async (d) => fs.existsSync(await c.ownerFile(d)))), [false, false]);
  const listed = git(dir, ['worktree', 'list', '--porcelain']);
  assert.ok(gone.every((d) => !listed.includes(`${path.basename(d)}\n`)) && listed.includes('merge-candidate-t11'), listed);
  assert.deepStrictEqual(['t11', 't12'].map((id) => infos(c, new RegExp(`merge-candidate-${id} is named like .* left alone`)).length), [1, 1]);
});

test('t3036: _sweepMergeCandidates, _candidateScratch — a scratch checkout named for two tickets is removed at boot when its owner is dead, and kept as a single one is', async () => {
  const c = await stopped('landed');
  const { dir } = c.repo;
  const { m, team } = c.f;
  const add = (d) => { git(dir, ['worktree', 'add', '-q', '--detach', d, 'master']); return d; };
  const named = await m._candidateScratch(team, 't7', 't8');
  assert.strictEqual(named.dir, `${dir}-merge-candidate-t7-t8`);
  const gone = [add(named.dir), add(path.join(dir, '.clodex-wt', 'merge-candidate-t9-t10'))];
  const live = add(`${dir}-merge-candidate-t11-t12`);
  const unowned = add(`${dir}-merge-candidate-t13-t14`);
  const odd = [add(`${dir}-merge-candidate-t7-t8-t9`), add(`${dir}-merge-candidate-t7-mine`)];
  const files = [];
  for (const d of gone) files.push(await owned(c, d, DEAD));
  for (const d of odd) await owned(c, d, DEAD);
  await owned(c, live, LIVE);
  assert.strictEqual(named.ownerFile, files[0]);
  await c.boot();
  assert.deepStrictEqual([...gone, ...files].map((p) => fs.existsSync(p)), [false, false, false, false]);
  assert.deepStrictEqual([live, unowned, ...odd].map((d) => fs.existsSync(d)), [true, true, true, true]);
  assert.deepStrictEqual([infos(c, /merge-candidate-t13-t14 is named like .* left alone/).length, infos(c, /merge-candidate-t11-t12 belongs to .* left alone/).length], [1, 1]);
});

test('t3022: _testMergeCandidate — a checkout in the way with no owner record is not removed, and the lead is told', async () => {
  const c = candidateFixture(['green']);
  const mine = `${c.repo.dir}-merge-candidate-t1`;
  git(c.repo.dir, ['worktree', 'add', '-q', '--detach', mine, 'master']);
  fs.writeFileSync(path.join(mine, 'notes.txt'), 'not committed\n');
  await c.run();
  assert.strictEqual(fs.readFileSync(path.join(mine, 'notes.txt'), 'utf8'), 'not committed\n');
  assert.deepStrictEqual([c.built.length, c.f.masterHead(), c.f.one().mergeError], [0, c.before, 'candidate']);
  assert.match(c.f.esc()[0].body, /merge-candidate-t1 is in the way \(no owner record/);
});

for (const [what, step, ref, change] of [
  ['record that matches nothing', 'candidate-record', null, { tree: 'f'.repeat(40) }],
  ['branch that moved', 'moved', 'tl-1', {}],
]) {
  test(`t3022: _recoverMergeCandidate — a reject that lands while boot settles a ${what} gets no mergeError and no escalation`, async () => {
    let live = false;
    const reject = () => { if (live) c.patch({ state: 'open', reworkRound: 1, mergeCandidate: undefined }); live = false; };
    const c = await stopped('tested', { hooks: {
      isMerged: async (...a) => { const r = await realGit.isMerged(...a); if (!ref) reject(); return r; },
      revParse: async (...a) => { const r = await realGit.revParse(...a); if (ref && a[1] === ref) reject(); return r; },
    } });
    c.patch({ mergeCandidate: { ...c.f.one().mergeCandidate, ...change } });
    if (ref) commitOnBranch(c.repo.dir, ref, 'later.txt', 'later\n');
    live = true;
    await c.boot();
    assert.strictEqual(infos(c, new RegExp(`recovery of the tested merge of t1 ABANDONED at ${step}: the ticket is open`)).length, 1, 'ENTER: the settle reached that stop after the reject');
    assert.deepStrictEqual([c.f.one().state, c.f.one().mergeError, c.f.one().mergeWaiting, c.f.esc().length, c.f.masterHead()], ['open', undefined, undefined, 0, c.before]);
  });
}

for (const at of ['published', 'landed']) {
  test(`t3022: _settleCandidateAtBoot — a merge ${at} and then reverted on the trunk while the app was down is not announced: the lead gets the reverting commit and nothing is removed`, async () => {
    const c = await stopped(at);
    git(c.repo.dir, ['revert', '--no-edit', '-m', '1', c.built[0].sha]);
    const revert = c.f.masterHead();
    await c.boot();
    assert.deepStrictEqual([c.f.masterHead(), c.again(), c.f.landed().length, holdOf(c.repo)], [revert, [0, 0], 0, null]);
    assert.deepStrictEqual([c.f.one().mergeError, c.f.one().mergeWaiting, c.f.one().closedOut], ['reverted', undefined, undefined]);
    assert.strictEqual(git(c.repo.dir, ['rev-parse', 'tl-1']), c.built[0].tip);
    assert.strictEqual(c.f.esc().length, 1);
    assert.ok(c.f.esc()[0].body.includes(`later reverted by ${revert.slice(0, 12)}`), c.f.esc()[0].body);
    const said = [];
    await c.f.m._taskAccept(c.f.m.sessions.get('lead'), c.f.team, { type: 'task', sub: 'accept', id: 't1', body: '' }, (t) => said.push(t));
    assert.match(said[0], /MERGE FAILED at "reverted", and an ancestor test cannot tell a merge that still stands from one that was reverted/);
    assert.doesNotMatch(said[0], /never merged this branch|no merge commit came out/);
  });
}

test('t3022: _settleCandidateAtBoot — a merge reverted and then restored by a revert of the revert is closed out', async () => {
  const c = await stopped('published');
  git(c.repo.dir, ['revert', '--no-edit', '-m', '1', c.built[0].sha]);
  git(c.repo.dir, ['revert', '--no-edit', 'HEAD']);
  await c.boot();
  assert.deepStrictEqual([c.f.one().closedOut, c.f.one().mergeError, c.f.landed().length], [true, undefined, 1]);
});

test('t3022: _candidateRunElsewhere, _tellCandidateElsewhere — a candidate row whose checkout another live process owns is left alone with its checkout, and taken up once that owner is gone', async () => {
  const c = await stopped('suite');
  await owned(c, c.scratchDir, LIVE);
  const edited = path.join(c.repo.dir, 'base.txt');
  const before = fs.readFileSync(edited, 'utf8');
  fs.writeFileSync(edited, 'an edit the merge gates refuse\n');
  const row = c.f.one();
  await c.boot();
  assert.deepStrictEqual([c.f.one(), c.built.length, fs.existsSync(c.scratchDir)], [row, 1, true]);
  assert.strictEqual(infos(c, /another-mac is testing its merge in .* left alone/).length, 1);
  const waitNotices = () => c.f.gated.filter((g) => g.target === 'lead' && g.body.startsWith('[ticket t1 MERGE WAITING]')).map((g) => g.body);
  await c.retries.scheduled.shift().fn();
  assert.deepStrictEqual([c.f.one(), c.built.length, c.retries.scheduled.length], [row, 1, 1], 'still owned: looked at again later');
  assert.strictEqual(waitNotices().length, 1, 'told once, not at every look');
  for (const part of ['Clodex process 1 on another-mac', c.scratchDir, await c.ownerFile(c.scratchDir), new Date(JSON.parse(LIVE).owner.deadline).toISOString()]) assert.ok(waitNotices()[0].includes(part), `${part}\n${waitNotices()[0]}`);
  fs.writeFileSync(edited, before);
  await owned(c, c.scratchDir, DEAD);
  const requeue = c.f.m._requeueOneWaiting;
  c.f.m._requeueOneWaiting = async () => { throw new Error('the board could not be read'); };
  await c.retries.scheduled.shift().fn();
  c.f.m._requeueOneWaiting = requeue;
  assert.deepStrictEqual([c.built.length, c.retries.scheduled.length, c.f.m._candidatesElsewhere.size], [1, 1, 1], 'a throw keeps the watch');
  await c.retries.scheduled.shift().fn();
  await c.f.m._mergeChain;
  assert.deepStrictEqual([c.built.length, c.retries.scheduled.length], [2, 0]);
  closedAt(c, c.built[1].sha);
});

test('t3022: _mergeThroughCandidate — a merge whose checkout another live process owns builds nothing and does not touch the row', async () => {
  const c = candidateFixture(['green']);
  const scratch = `${c.repo.dir}-merge-candidate-t1`;
  c.ownerFile = async (dir) => realGit.candidateOwnerFile({ repoTop: c.repo.dir, dir });
  await owned(c, scratch, LIVE);
  c.f.tstore.save(c.f.team.root, [{ ...c.f.one(), mergeWaiting: 'testing-candidate' }]);
  const row = c.f.one();
  await c.run();
  assert.deepStrictEqual([c.f.one(), c.built.length, c.f.esc().length, c.retries.scheduled.length], [row, 0, 0, 1]);
});

test('t3022: _testMergeCandidate — a checkout another live process took over during the run is not removed at its end', async () => {
  let file = null;
  const c = candidateFixture(['green'], { during: () => fs.writeFileSync(file, LIVE) });
  const scratch = `${c.repo.dir}-merge-candidate-t1`;
  file = await realGit.candidateOwnerFile({ repoTop: c.repo.dir, dir: scratch });
  await c.run();
  assert.deepStrictEqual([fs.existsSync(scratch), fs.readFileSync(file, 'utf8')], [true, LIVE]);
  assert.strictEqual(infos(c, /could not be removed: it belongs to Clodex process 1 on another-mac/).length, 1);
});

test('t3022: a restart while the suite of a rebuild runs keeps the rebuild count', async () => {
  const c = await stopped('suite', { during: (x, n) => x.operatorCommit(`again-${n}.txt`) });
  c.patch({ mergeCandidate: { rebuilds: 3 } });
  await c.boot();
  assert.deepStrictEqual([c.built.length, c.f.one().mergeError, 'mergeCandidate' in c.f.one()], [2, 'trunk-moved', false]);
  assert.match(c.f.esc()[0].body, /built and tested 4 times/);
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
