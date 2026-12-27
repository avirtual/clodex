'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');

const { git, holdFile, holdOf, LANDED, ACCEPT, boxMergeClient, landingFixture, plantRunner, leadVerb, addMergeTicket, trunkBranch } = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture, isCandidate } = require('./lib/merge-candidate-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { writeBox } = require('../team-box');
const { ticketStep } = require('../ticket-step');

const tree = (repo, ref) => git(repo.dir, ['rev-parse', `${ref}^{tree}`]);

test('t3016: with the candidate lane a green suite on the would-be merge publishes exactly that commit, with no hold and no suite after it', async () => {
  const c = candidateFixture(['green']);
  const { repo, f, before, run } = c;
  let held = null;
  c.f.deps.gitWorktree.publishMergeCandidate = ((real) => async (o) => { held = holdOf(repo); return real(o); })(c.f.deps.gitWorktree.publishMergeCandidate);
  await run();
  const m = c.built[0];
  assert.strictEqual(m.ok, true, m.error);
  assert.strictEqual(f.masterHead(), m.sha);
  assert.deepStrictEqual([tree(repo, 'master'), git(repo.dir, ['log', '-1', '--format=%P', 'master'])], [m.tree, `${before} ${f.one().rounds[0].headSha}`]);
  assert.deepStrictEqual(c.runs.map((r) => [isCandidate(r.cwd), r.head, r.kind, r.waiting]), [[true, m.sha, 'candidate', 'testing-candidate']], 'one suite, on the candidate');
  assert.deepStrictEqual([held, holdOf(repo), fs.existsSync(holdFile(repo).replace(/[^/]+$/, 'history.jsonl'))], [null, null, false]);
  assert.strictEqual(git(repo.dir, ['status', '--porcelain', '--untracked-files=no']), '');
  const row = f.one();
  assert.deepStrictEqual([row.closedOut, row.acceptedBy, row.mergeError, row.mergeWaiting, row.mergeHold], [true, 'ticket-loop', undefined, undefined, undefined]);
  assert.strictEqual(git(repo.dir, ['branch', '--list', 'tl-1']), '');
  assert.strictEqual(f.landed().length, 1);
  const { body } = f.landed()[0];
  assert.ok(body.includes(`tl-1 → master as ${m.sha}`) && body.includes(`tested before the merge at ${m.sha.slice(0, 12)}`), body);
  assert.doesNotMatch(body, /after the merge/);
  assert.deepStrictEqual([f.esc().length, c.scratch()], [0, [1, 0]]);
});

test('t3016: the identity and the suite evidence are on the ticket before the trunk moves', async () => {
  const c = candidateFixture(['green']);
  await c.run();
  const [m, p] = [c.built[0], c.published[0]];
  assert.strictEqual(c.published.length, 1);
  assert.deepStrictEqual([p.trunk, p.base, p.sha], [c.before, c.before, m.sha], 'ENTER: read while master was still the base');
  const { suite, startedAt, ...identity } = p.row.mergeCandidate;
  assert.deepStrictEqual(identity, {
    base: c.before, tip: p.row.rounds[0].headSha, sha: m.sha, tree: m.tree, target: 'master', branch: 'tl-1', reviewRound: 1,
    landedOn: { reviewRound: 1, reworkRound: null }, merged: {},
  });
  assert.deepStrictEqual([suite.outcome, suite.totals, suite.summary, suite.notes], ['pass', { pass: 5, fail: 0, tests: 5 }, '5/5 passing, 0 failing (exit 0)', null]);
  assert.ok(Number.isFinite(startedAt));
  assert.ok(c.f.one().mergeCandidate.landedAt >= startedAt);
});

test('t3016: _landMergeCandidate publishes and closes out from the persisted record alone', async () => {
  const c = candidateFixture(['green']);
  const real = c.f.m._landMergeCandidate;
  c.f.m._landMergeCandidate = async () => { throw new Error('the app stopped here'); };
  await c.run();
  assert.deepStrictEqual([c.f.masterHead(), c.f.one().mergeCandidate.sha], [c.before, c.built[0].sha], 'ENTER: tested, recorded, not published');
  assert.deepStrictEqual(await real.call(c.f.m, c.f.team, 't1'), { ok: true });
  assert.deepStrictEqual([c.f.masterHead(), c.f.one().closedOut, c.f.landed().length], [c.built[0].sha, true, 1]);
});

test('t3016: the lane off or unset keeps the post order: merge in the root, suite on the trunk, no candidate', async () => {
  for (const lane of ['post', null]) {
    const c = candidateFixture(['red'], { lane });
    await c.run();
    const sha = c.f.masterHead();
    assert.notStrictEqual(sha, c.before);
    assert.deepStrictEqual([c.built.length, c.published.length, c.runs.map((r) => [r.cwd, r.kind, r.waiting])], [0, 0, [[c.repo.dir, 'post-merge', 'merging']]], String(lane));
    assert.deepStrictEqual([c.f.one().closedOut, 'mergeCandidate' in c.f.one(), c.f.esc().length], [true, false, 0]);
    const plain = landingFixture('green');
    await plain.run();
    const words = (f, shas) => f.landed().map((g) => shas.reduce((t, s) => t.split(s).join('SHA'), g.body));
    assert.deepStrictEqual(words(c.f, [sha]), words(plain.f, [plain.f.masterHead()]));
    assert.strictEqual(words(c.f, [sha]).length, 1);
  }
});

test('t3016: CLODEX_MERGE_SHA and CLODEX_MERGE_BASE name the tested merge, and no other run inherits them', async (t) => {
  const saved = [process.env.CLODEX_MERGE_SHA, process.env.CLODEX_MERGE_BASE];
  t.after(() => ['CLODEX_MERGE_SHA', 'CLODEX_MERGE_BASE'].forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; }));
  Object.assign(process.env, { CLODEX_MERGE_SHA: 'stale', CLODEX_MERGE_BASE: 'stale' });
  const seen = (c) => c.runs.map((r) => [r.kind, r.sha, r.base]);

  const c = candidateFixture(['red', 'green']);
  await c.run();
  assert.deepStrictEqual(seen(c), Array(2).fill(['candidate', c.built[0].sha, c.before]));

  const hand = candidateFixture(['green']);
  await hand.f.m._runTicketSuite(hand.f.team, hand.f.one(), hand.repo.dir, {});
  await hand.f.m._runTicketSuite(hand.f.team, { id: 'staging-check' }, hand.repo.dir, { merge: true, kind: 'staging-check' });
  assert.deepStrictEqual(seen(hand), [['verify', undefined, undefined], ['staging-check', undefined, undefined]]);
});

test('t3016: in the post lane the post-merge suite and a re-verify carry the merge and its first parent', async () => {
  const c = candidateFixture([], { lane: 'post', root: 'crash' });
  await c.run();
  const sha = c.f.masterHead();
  assert.strictEqual(holdOf(c.repo).state, 'unverified', 'ENTER: held');
  plantRunner(c.repo, 'green');
  await leadVerb(c.f, 'verify');
  assert.deepStrictEqual(c.runs.map((r) => [r.kind, r.sha, r.base]), Array(2).fill(['post-merge', sha, c.before]));
  assert.strictEqual(holdOf(c.repo), null);
});

test('t3016: a red the second run does not repeat is published with a likely-flake note', async () => {
  const c = candidateFixture(['red', 'green']);
  await c.run();
  assert.deepStrictEqual([c.f.masterHead(), c.candidateRuns().length, c.f.one().closedOut], [c.built[0].sha, 2, true]);
  assert.match(c.f.landed()[0].body, /Likely flake: the merge broke this; and this one too\. The first run of that merge failed/);
  assert.deepStrictEqual(c.f.one().flakyFirstRun.names, ['the merge broke this', 'and this one too']);
  assert.deepStrictEqual(c.scratch(), [1, 0]);
});

test('t3016: two accepted tickets each test on the trunk the other left', async () => {
  const c = candidateFixture(['green']);
  trunkBranch(c.repo, 2);
  addMergeTicket(c.f, c.repo, 't2', 'tl-2');
  c.f.m._queueAutoMerge(c.f.team, 't1', LANDED, ACCEPT);
  await c.f.m._queueAutoMerge(c.f.team, 't2', LANDED, ACCEPT);
  assert.deepStrictEqual(c.built.map((b) => b.base), [c.before, c.built[0].sha]);
  assert.strictEqual(c.f.masterHead(), c.built[1].sha);
  assert.strictEqual(c.f.landed().length, 2);
});

test('t3016: a staging ticket keeps its own merge order in the candidate lane', async () => {
  const c = candidateFixture(['green']);
  let lane = 0;
  c.f.m._mergeThroughCandidate = async () => { lane += 1; };
  await c.run();
  assert.strictEqual(lane, 1, 'ENTER: a trunk ticket takes the lane');
  git(c.repo.dir, ['branch', 'staging', 'master']);
  c.f.tstore.save(c.f.team.root, [{ ...c.f.one(), staging: 'staging' }]);
  await c.run();
  assert.strictEqual(lane, 1);
});

test('t3016: both copies of MERGE_WAITS name the same states, testing-candidate included', () => {
  const read = (file) => /const MERGE_WAITS = (?:Object\.freeze\()?(\[[^\]]+\])/.exec(fs.readFileSync(require.resolve(file), 'utf8'))[1];
  assert.strictEqual(read('../team-tickets'), read('../operator-assistant-tools'));
  assert.ok(read('../team-tickets').includes("'testing-candidate'"));
});

test('t3016: the board names the state while the candidate suite runs', async () => {
  let text = null;
  const c = candidateFixture(['green'], { during: ({ f }) => { text = f.m._taskListText(f.team, 'done', Date.now()); } });
  await c.run();
  assert.match(text, /\(accepted: testing its merge\)/);
});

test('t3408: the board shows a ticket that waits for a runner in the words of its step, beside one whose merge is tested', () => {
  const { f } = candidateFixture(['green']);
  const now = Date.now();
  const base = { ...f.one(), mergeWaiting: 'testing-candidate', lastActivityAt: now };
  const waits = { ...base, title: 'waits', mergeRetry: { attempts: 2, of: 6, since: now, nextAt: now, code: 'runner-unreachable' } };
  f.tstore.save(f.team.root, [waits, { ...base, id: 't2', title: 'tests' }]);
  const rows = f.m._taskListText(f.team, 'done', now).split('\n').filter((l) => /^t[12] /.test(l));
  assert.deepStrictEqual(rows.map((l) => l.split(' — ').pop()), ['waits (accepted: runner unreachable, retry 3 of 6)', 'tests (accepted: testing its merge)']);
  assert.strictEqual(ticketStep(waits, null, null, now).text, 'accepted: runner unreachable, retry 3 of 6 (0s)');
});

test('t3016: a candidate the runner did not decide runs at home, and the notice and the board say what that run is', async () => {
  let text = null;
  const c = candidateFixture(['green'], { during: ({ f }) => { text = f.m._taskListText(f.team, 'done', Date.now()); } });
  const { f } = c;
  const b = boxMergeClient('green', []);
  f.deps.getSuiteClient = () => ({ ...b.client, run: async () => ({ unknown: 'cancelled on runner', res: null, record: null }) });
  f.m._runnerPeerStatus = () => ({ id: 'p1', online: true, caps: ['suite'] });
  f.m._pickPool = async () => null;
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on' };
  f.team.dir = mkTmpRoot('clodex-box-candidate-');
  writeBox(f.team.dir, b.def);
  await c.run();
  assert.match(text, /\(accepted: testing its merge, suite at home \(.* of \d+ min\)\)/);
  const { body } = f.gated.find((g) => /the runner did not decide/.test(g.body));
  assert.match(body, /did not decide the merge candidate suite .*[\s\S]*a pass publishes that merge/);
  assert.doesNotMatch(body, /Do not commit or merge/);
  assert.strictEqual(f.masterHead(), c.built[0].sha);
  assert.match(f.landed()[0].body, /passing, 0 failing \(exit 0\) \(home, box unavailable/);
});
