'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { ACCEPT, MERGE_SLOW, SUITE_STUBS, git, commitOnBranch, leadVerb } = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture } = require('./lib/merge-candidate-fixture');
const { heldLoop } = require('./helpers/ticket-loop-verify-fixture');
const { ownRunTotals, buildReviewScope } = require('../ticket-review-scope');

const DIGEST = '[clodex-run-tests] own: 41/41 green (12s) — 3 files: 1 changed, 1 by subject, 1 scanners';
const REWORK = 'VERDICT: REWORK\n\nMUST-FIX\n- work.txt:1 is wrong\n\nNITS\n(none)\n';

async function until(what, ready) {
  const end = Date.now() + 30000;
  while (!ready()) {
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function loop({ suites = ['green'], lane = 'review-first', ticketOver = {}, ...over } = {}) {
  const c = candidateFixture(suites, { lane, ticketOver: { state: 'open', loopStep: undefined, report: undefined, rounds: [], ...ticketOver }, ...over });
  const { f, repo } = c;
  const wt = path.join(repo.dir, 'wt', 'scripts');
  fs.mkdirSync(wt, { recursive: true });
  fs.writeFileSync(path.join(wt, 'run-tests.js'), SUITE_STUBS.green);

  c.done = async (report) => {
    const n = f.created.length;
    f.m._taskDone(f.m.sessions.get('team-hand'), f.team, { type: 'task', sub: 'done', id: 't1', body: report }, () => {});
    await until('a reviewer', () => f.created.length > n);
    await until('the spawn to settle', () => !f.one().verifyPhase);
    return f.created[f.created.length - 1];
  };
  c.verdict = async (reviewer, text) => {
    f.persistence.upsert({ name: reviewer.name, ephemeral: true, reviewFor: 'lead', reviewTicket: 't1' });
    f.m._handleReviewDone(f.m.sessions.get(reviewer.name) || f.seat(reviewer.name), text);
    await f.m._mergeChain;
  };
  c.verify = async () => (await leadVerb(f, 'verify'))[0];
  return c;
}

test('t3033: review-first — done goes to the reviewer with no suite run, and the scope says so with the own-run totals', async () => {
  const c = loop();
  const r = await c.done(`Did it.\n${DIGEST}\nDeviations: none.`);
  assert.strictEqual(c.runs.length, 0, 'no suite before the review');
  const row = c.f.one();
  assert.deepStrictEqual([row.state, row.loopStep, row.suiteAfterAccept, row.suiteProvenance.verify, row.verifyHold], ['done', 'review', true, null, undefined]);
  assert.strictEqual(row.rounds[0].diffFile, 'review-t1-r1.diff');
  assert.match(r.systemPrompt, /SUITE: the full test suite has NOT run on the commit you are reviewing/);
  assert.match(r.systemPrompt, /shape checks\. Its totals line: own: 41\/41 green \(12s\) — 3 files: 1 changed, 1 by subject, 1 scanners\n/);
  assert.doesNotMatch(r.systemPrompt, /loop RAN the full test suite/);
});

for (const [lane, kinds] of [['post', ['verify', 'post-merge']], ['candidate', ['verify', 'candidate']], ['review-first', ['candidate']]]) {
  test(`t3033: ${lane} — the full runs of one clean ticket, in order, around its reviewer`, async () => {
    const c = loop({ lane });
    const r = await c.done(DIGEST);
    const before = c.runs.map((x) => x.kind);
    assert.match(r.systemPrompt, lane === 'review-first' ? /has NOT run on the commit/ : /loop RAN the full test suite on this branch and it was GREEN/);
    await c.verdict(r, ACCEPT);
    assert.deepStrictEqual([before, c.runs.map((x) => x.kind)], [lane === 'review-first' ? [] : ['verify'], kinds]);
    assert.deepStrictEqual([c.f.landed().length, c.f.one().closedOut, c.f.esc().length], [1, true, 0]);
    assert.strictEqual('suiteAfterAccept' in c.f.one(), lane === 'review-first');
  });
}

test('t3033: a red would-be merge sends the ticket back by the suite, and round 2 says so to its reviewer', async () => {
  const c = loop({ suites: ['red', 'red', 'green'] });
  await c.verdict(await c.done(DIGEST), ACCEPT);
  const back = c.f.one();
  assert.deepStrictEqual([back.state, back.reworkRound, back.sentBackBy, c.f.masterHead(), c.candidateRuns().length], ['open', 1, 'suite', c.before, 2]);
  assert.match(c.f.gated.find((g) => g.target === 'team-hand').body, /FAILING in both runs: the merge broke this; and this one too/);

  commitOnBranch(c.repo.dir, 'tl-1', 'fix.txt', 'the fix\n');
  const r = await c.done(DIGEST);
  assert.strictEqual(r.name, 'team-reviewer-1-r2');
  assert.match(r.systemPrompt, /THIS IS ROUND 2\. Round 1 returned ACCEPT, and it was then sent back by the suite/);
  assert.match(r.systemPrompt, /FAILING in both runs: the merge broke this; and this one too/);
  assert.doesNotMatch(r.systemPrompt, /the lead sent it back anyway/);
  assert.strictEqual(c.f.one().loopStep, 'review', 'the ACCEPT of round 1 lands nothing');
  await c.verdict(r, ACCEPT);
  assert.deepStrictEqual([c.f.one().closedOut, c.f.landed().length, c.candidateRuns().length, c.trunkRuns().length, c.runs.length], [true, 1, 3, 1, 4], 'two red runs, one of the trunk to compare, one green; none on the branch');
});

test('t3033: a REWORK verdict costs no suite', async () => {
  const c = loop();
  await c.verdict(await c.done(DIGEST), REWORK);
  assert.deepStrictEqual([c.f.one().verdict, c.f.one().state, c.f.one().reworkRound, c.runs.length], ['REWORK', 'open', 1, 0]);
});

test('t3033: a commit made after the review diff voids its ACCEPT: no suite, no merge, and the tip gets its own reviewer', async () => {
  const c = loop();
  const r = await c.done(DIGEST);
  const reviewed = c.f.one().rounds[0].headSha;
  const late = commitOnBranch(c.repo.dir, 'tl-1', 'late.txt', 'unreviewed\n');
  await c.verdict(r, ACCEPT);
  assert.deepStrictEqual([c.f.one().mergeError, c.f.one().verdict, c.f.masterHead(), c.runs.length], [undefined, undefined, c.before, 0]);
  const notice = c.f.gated.find((g) => g.target === 'lead' && /ACCEPT DISCARDED\]/.test(g.body));
  assert.ok(notice && notice.body.includes(reviewed.slice(0, 8)) && notice.body.includes(late.slice(0, 8)), `the lead is told which commit was read and which is there now. Got:\n${c.f.gated.map((g) => g.body).join('\n---\n')}`);
  await until('a reviewer for the tip', () => c.f.created.length > 1 && !c.f.one().verifyPhase);
  const again = c.f.persistence.get(c.f.created[c.f.created.length - 1].name);
  assert.deepStrictEqual([again.reviewHead, c.f.one().rounds[0].headSha, c.f.one().loopStep], [late, late, 'review']);
});

test('t3033: task verify on a review-first ticket names what it waits for at each step', async () => {
  const c = loop({ during: (x, n) => { if (n === 1) x.said = x.verify(); } });
  const head = 'error: ticket t1 has no branch suite to run: under merge-lane review-first its full suite runs once, on the would-be merge, after an ACCEPT. It is waiting for ';
  const said = async (wait) => {
    const got = await c.verify();
    assert.ok(got.startsWith(head + wait), got);
  };
  await said('its hand to close it');
  const r = await c.done(DIGEST);
  await said('the verdict of review round 1');
  assert.strictEqual(c.runs.length, 0);
  c.verify = async () => new Promise((done) => c.f.m._taskVerify(c.f.m.sessions.get('lead'), c.f.team, { type: 'task', sub: 'verify', id: 't1', body: '' }, done, done));
  await c.verdict(r, ACCEPT);
  const testing = await c.said;
  assert.ok(testing.startsWith(`${head}its merge (accepted: testing its merge`), testing);
  assert.strictEqual(c.f.one().closedOut, true);
  assert.match(await c.verify(), /only a ticket held at "verify: box" can be re-verified/);
});

test('t3033: a staging ticket on a review-first team still runs its own tests before its merge', async () => {
  const c = loop({
    ticketOver: { staging: 'stage-1' },
    extraDeps: { selectOwnTests: () => ({ ok: true, base: 'stage-1', files: ['test/a.test.js'], counts: '1 files' }) },
  });
  commitOnBranch(c.repo.dir, 'master', 'x.txt', 'x\n');
  git(c.repo.dir, ['branch', 'stage-1', c.repo.baseSha]);
  c.f.m._queueAutoMerge = () => { c.queued = c.runs.map((x) => x.kind); };
  c.f.m._taskDone(c.f.m.sessions.get('team-hand'), c.f.team, { type: 'task', sub: 'done', id: 't1', body: DIGEST }, () => {});
  await until('the staging merge to be queued', () => c.queued);
  assert.deepStrictEqual([c.queued, c.f.created.length, c.f.one().verdict, c.f.one().unreviewed, 'suiteAfterAccept' in c.f.one()], [['verify'], 0, 'ACCEPT', true, false]);
});

test('t3033: a branch with no commits is still held for its hand before any reviewer, and closing again clears it', async () => {
  const c = loop({ ticketOver: {} });
  const real = c.f.deps.gitWorktree.commitsOnBranch;
  c.f.deps.gitWorktree.commitsOnBranch = async () => ({ ok: true, count: 0 });
  c.f.m._taskDone(c.f.m.sessions.get('team-hand'), c.f.team, { type: 'task', sub: 'done', id: 't1', body: DIGEST }, () => {});
  await until('the hold', () => c.f.one().verifyHold);
  assert.deepStrictEqual([c.f.one().verifyHold.step, c.f.created.length], ['verify: commits-on-branch', 0]);
  c.f.deps.gitWorktree.commitsOnBranch = real;
  await c.done(DIGEST);
  assert.deepStrictEqual([c.f.one().loopStep, c.f.one().verifyHold, c.runs.length], ['review', undefined, 0]);
});

test('t3033: a refused reviewer spawn does not claim a passed verify, and task retry spawns it on the same scope', async () => {
  const c = loop();
  const real = c.f.m._handleTeamReview;
  c.f.m._handleTeamReview = (s, scope, opts) => opts.onReply('error: no room');
  c.f.m._taskDone(c.f.m.sessions.get('team-hand'), c.f.team, { type: 'task', sub: 'done', id: 't1', body: DIGEST }, () => {});
  await until('the escalation', () => c.f.esc().length);
  assert.match(c.f.esc()[0].body, /the review diff was written, and no suite has run on the branch; the reviewer spawn was refused/);
  assert.doesNotMatch(c.f.esc()[0].body, /verify passed/);
  assert.match(await c.verify(), /It is waiting for you \(stopped: needs the lead \(review: spawn\)/);
  c.f.m._handleTeamReview = real;
  c.f.m._taskRetry(c.f.m.sessions.get('lead'), c.f.team, { type: 'task', sub: 'retry', id: 't1' }, () => {});
  await until('the reviewer', () => c.f.created.length);
  assert.match(c.f.created[0].systemPrompt, /has NOT run on the commit you are reviewing/);
  assert.strictEqual(c.runs.length, 0);
});

test('t3033: a hold of the box suite left by another lane goes to review when the lead verifies it, home or not', async () => {
  for (const home of [false, true]) {
    const h = heldLoop();
    const { f } = h.p.b;
    h.p.seed();
    await h.p.loop();
    assert.strictEqual((f.one().verifyHold || {}).step, 'verify: box', 'ENTER: held');
    f.team.mergeLane = 'review-first';
    const said = await leadVerb(f, 'verify', { home, body: home ? 'no box' : '' });
    await until('a reviewer', () => f.created.length);
    assert.match(said[0], /goes to review with no suite first/);
    assert.deepStrictEqual([f.one().loopStep, f.one().suiteAfterAccept, f.one().homeBypass], ['review', true, undefined]);
  }
});

test('t3033: own-run totals come from the last digest line of the report', () => {
  assert.strictEqual(ownRunTotals(`${DIGEST}\n[clodex-run-tests] own: 40/41 green, 1 failing (9s): boom\n`), 'own: 40/41 green, 1 failing (9s): boom');
  assert.strictEqual(ownRunTotals('I ran my own: tests, 41/41 green'), null);
  assert.strictEqual(ownRunTotals(null), null);
  const scope = (totals) => buildReviewScope({ ticket: { id: 't1' }, suiteState: 'after-accept', ownTotals: totals });
  assert.match(scope('own: 40/41 green, 1 failing (9s): boom'), /By the report, that run did not pass\. Its totals line: own: 40\/41/);
  assert.match(scope('own: 0 test files selected for this branch (nothing run)'), /did not pass\. Its totals line: own: 0 test files/);
  assert.doesNotMatch(scope('own: 41/41 green (12s)'), /did not pass|quotes no result line/);
  assert.match(scope(null), /The report quotes no result line of that run, so nothing here shows that it ran or passed\./);
});

test('t3033: _stampSuiteAfterAccept — a ticket closed again once the team is back on post runs its branch suite, and the scope says green', async () => {
  const c = loop();
  await c.verdict(await c.done(DIGEST), REWORK);
  assert.strictEqual(c.f.one().suiteAfterAccept, true, 'ENTER: round 1 had no suite');
  c.f.team.mergeLane = 'post';
  commitOnBranch(c.repo.dir, 'tl-1', 'fix.txt', 'the fix\n');
  const r = await c.done(DIGEST);
  assert.deepStrictEqual([c.runs.map((x) => x.kind), 'suiteAfterAccept' in c.f.one()], [['verify'], false]);
  assert.match(r.systemPrompt, /loop RAN the full test suite on this branch and it was GREEN/);
});

test('t3033: a ticket cancelled while its review diff is written gets no reviewer', async () => {
  const c = loop();
  const { f } = c;
  const real = f.deps.gitWorktree.diffText;
  f.deps.gitWorktree.diffText = async (...a) => {
    const r = await real(...a);
    f.tstore.save(f.team.root, [{ ...f.one(), state: 'cancelled', loopStep: undefined }]);
    return r;
  };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: DIGEST }]);
  await f.m._runTicketLoop(f.team, 't1');
  assert.deepStrictEqual([f.created.length, f.one().state, f.one().loopStep, f.esc().length], [0, 'cancelled', undefined, 0]);
});

test('t3033: a review asked for by hand during the checks is refused without naming a suite, and a retry with no diff on record says what runs again', () => {
  const { f, repo } = loop();
  const row = { ...f.one(), state: 'done', loopStep: 'verify', suiteAfterAccept: true };
  const ask = () => { let said = null; f.m._handleTeamReview(f.m.sessions.get('lead'), 'look at it', { onReply: (m) => { said = m; } }); return said; };
  f.tstore.save(f.team.root, [row]);
  assert.match(ask(), /its OWN reviewer for it once the review diff is written — seconds, with no suite before the review — and it looks unreviewed/);
  f.tstore.save(f.team.root, [{ ...row, suiteAfterAccept: undefined }]);
  assert.match(ask(), /once the branch's full suite passes — usually a couple of minutes/);

  f.tstore.save(f.team.root, [{ ...row, loopStep: undefined, worktree: { ...row.worktree, path: path.join(repo.dir, 'wt') }, rounds: [{ round: 1 }], events: [{ kind: 'escalated', by: 'ticket-loop', at: 1, step: 'review: spawn' }] }]);
  f.m._runTicketLoop = () => {};
  const said = [];
  f.m._taskRetry(f.m.sessions.get('lead'), f.team, { type: 'task', sub: 'retry', id: 't1' }, (m) => said.push(m));
  assert.deepStrictEqual(said, ['ticket t1: no review diff is recorded for round 1, so its git checks and its review diff run again before the review']);
});

const slowTest = (c) => commitOnBranch(c.repo.dir, 'tl-1', 'test/slow.test.js', `test('${MERGE_SLOW}', () => {});\n`);

test('t3034: _sendBackBySlowGate — a slow test of the branch goes back to its hand by the suite, with the slow-gate text, and round 2 says so', async () => {
  const c = loop({ suites: ['slowgateTwo', 'slowgate', 'green'] });
  slowTest(c);
  await c.verdict(await c.done(DIGEST), ACCEPT);
  const back = c.f.one();
  assert.deepStrictEqual([back.state, back.reworkRound, back.sentBackBy, back.mergeError, c.f.masterHead(), c.candidateRuns().length, c.f.esc().length], ['open', 1, 'suite', undefined, c.before, 2, 0]);
  const { body } = c.f.gated.filter((g) => g.target === 'team-hand').pop();
  assert.ok(body.includes(`SLOW GATE: ${MERGE_SLOW}\n`), body);
  assert.match(body, /These are tests a file your branch changed contains, and each ran past the six-second bar\. Nothing asserted wrong: .*test\/slow-tests\.json/);
  assert.match(body, /master did not move\. Close this ticket again once they are fixed\./);
  assert.doesNotMatch(body, /No reviewer was spawned/);

  commitOnBranch(c.repo.dir, 'tl-1', 'fix.txt', 'listed\n');
  const r = await c.done(DIGEST);
  assert.match(r.systemPrompt, /Round 1 returned ACCEPT, and it was then sent back by the suite/);
  await c.verdict(r, ACCEPT);
  assert.deepStrictEqual([c.f.one().closedOut, c.f.landed().length], [true, 1]);
});

for (const [what, over, own] of [
  ['a slow test the branch does not contain', { suites: ['slowgate'] }, false],
  ['two runs with no slow test in common', { suites: ['slowgate', 'slowgateOther'] }, true],
  ['a slow run and then no result', { suites: ['slowgate', 'crash'] }, true],
  ['a ticket whose branch suite ran', { suites: ['slowgate'], lane: 'candidate' }, true],
]) {
  test(`t3034: ${what} still stops at the lead as undecided`, async () => {
    const c = loop(over);
    if (own) slowTest(c);
    await c.verdict(await c.done(DIGEST), ACCEPT);
    const row = c.f.one();
    assert.deepStrictEqual([row.state, row.mergeError, row.sentBackBy, c.f.masterHead(), c.candidateRuns().length, c.f.esc().length], ['done', 'candidate-undecided', undefined, c.before, 2, 1]);
  });
}

test('t3034: _sendBackMerge — a slow test of the branch whose rework cannot be sent stops at the lead as merge: suite', async () => {
  const c = loop({ suites: ['slowgate'] });
  slowTest(c);
  const r = await c.done(DIGEST);
  c.f.m._rejectTicketFromLoop = () => ({ ok: false, error: 'no seat' });
  await c.verdict(r, ACCEPT);
  assert.strictEqual(c.f.one().mergeError, 'suite');
  assert.match(c.f.esc()[0].body, /stopped at: merge: suite[\s\S]*slow gate tripped on the would-be merge of tl-1 onto master[\s\S]*could not be sent back: no seat\nSLOW GATE: /);
});

test('t3034: a commit made while the would-be merge is tested voids the ACCEPT: the tested merge is not published', async () => {
  const c = loop({ during: (x) => commitOnBranch(x.repo.dir, 'tl-1', 'late.txt', 'unreviewed\n') });
  await c.verdict(await c.done(DIGEST), ACCEPT);
  assert.deepStrictEqual([c.f.one().mergeError, c.f.masterHead(), c.candidateRuns().length, c.published.length], ['moved', c.before, 1, 0]);
  assert.match(c.f.esc()[0].body, /A commit landed on the branch after the review\./);
});
