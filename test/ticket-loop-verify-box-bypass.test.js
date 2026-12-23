'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const {
  git, commitOnBranch, boxRemote, maskAt, provenanceLoop, GATE_HOLD, undecided, remeasureLoop,
} = require('./helpers/ticket-loop-verify-fixture');

const NO_SHARE_WHY = 'runner has no share assets@v1';
const HOME_REASON = 'the runner is gone for a day\nand this diff touches docs only';

function bypassLoop({ suite = 'green' } = {}) {
  const p = provenanceLoop({ testRunner: GATE_HOLD, box: true, suite });
  const f = p.b.f;
  const boxCalls = [];
  const stub = undecided('no-share', NO_SHARE_WHY);
  f.m._boxDecide = async (team, ticket) => { boxCalls.push(ticket.id); return stub(); };
  const loops = [];
  const loop = f.m._runTicketLoop;
  f.m._runTicketLoop = function (...args) { const r = loop.apply(this, args); loops.push(r); return r; };
  const replies = [];
  const verify = (who, body = HOME_REASON, home = true) => f.m._taskVerify(f.seat(who), f.team,
    home ? { type: 'task', sub: 'verify', id: 't1', who: null, home: true, body } : { type: 'task', sub: 'verify', id: 't1', who: null, body: '' },
    (m) => replies.push(m));
  const hold = async (over = {}) => {
    p.seed(over);
    await p.loop();
    assert.strictEqual(f.one().verifyHold.step, 'verify: box', 'ENTER: the ticket is held');
    boxCalls.length = 0; p.b.events.length = 0; f.gated.length = 0; f.broadcasts.length = 0; loops.length = 0;
  };
  const settle = async () => { await Promise.all(loops); await new Promise((r) => setImmediate(r)); };
  const sha = () => git(p.b.repo.dir, ['rev-parse', 'tl-1']);
  const move = () => commitOnBranch(p.b.repo.dir, 'tl-1', 'later.txt', 'later\n');
  const unused = () => f.gated.filter((g) => / home verify was authorised/.test(g.body)).map((g) => g.body);
  return { p, f, boxCalls, loops, replies, verify, hold, settle, sha, move, unused };
}

const HOME_REFUSAL_ROWS = [
  ['no body', 'lead', '', {}, 'error: a home verify needs a reason — [agent:task verify t1 home] <reason>'],
  ['a whitespace body', 'lead', ' \n\t ', {}, 'error: a home verify needs a reason — [agent:task verify t1 home] <reason>'],
  ['a 501-character reason', 'lead', 'x'.repeat(501), {}, 'error: a home verify reason is capped at 500 characters; this one has 501'],
  ['a non-lead', 'team-hand', 'why', {}, 'error: only the team lead (lead) can re-verify a ticket'],
  ['a ticket not held', 'lead', 'why', { state: 'open', loopStep: null }, 'error: ticket t1 is open — only a ticket held at "verify: box" can be sent through the home suite'],
  ['a ticket held for a non-box reason', 'lead', 'why', { verifyHold: { step: 'verify: diff', at: 1, evidence: 'e', recovery: 'infra' } }, /^error: ticket t1 is held at "verify: diff", not "verify: box"\. /],
  ['a ticket whose automatic retry is in flight', 'lead', 'why', { boxRetry: { attempts: 0, nextAt: 1, lastEndedAt: 1, inFlight: true } },
    'error: ticket t1 is on an automatic box retry — only a ticket held at "verify: box" can be sent through the home suite'],
];

for (const [label, who, body, seed, want] of HOME_REFUSAL_ROWS) {
  test(`t2384: [agent:task verify <id> home] is refused for ${label}`, async () => {
    const h = bypassLoop();
    if (Object.keys(seed).length) h.p.seed(seed); else await h.hold();
    const before = h.f.one();
    h.verify(who, body);
    if (want instanceof RegExp) assert.match(h.replies[0], want); else assert.deepStrictEqual(h.replies, [want]);
    assert.strictEqual(h.loops.length, 0, 'no verify started');
    assert.deepStrictEqual(h.f.one(), before, 'the ticket is untouched');
  });
}

test('t2384: a 500-character reason is accepted', async () => {
  const h = bypassLoop();
  await h.hold();
  h.verify('lead', 'y'.repeat(500));
  assert.strictEqual(h.loops.length, 1);
  await h.settle();
  assert.strictEqual(h.f.one().suiteProvenance.verify.bypass.reason, 'y'.repeat(500));
});

test('t2384: a home verify (_taskVerifyHome) of a no-share hold runs the home suite once, never the box, spawns the reviewer and records the bypass and its row (_bypassRow)', async () => {
  const h = bypassLoop();
  await h.hold();
  const sha = h.sha();
  h.verify('lead');
  const stamped = h.f.one();
  assert.deepStrictEqual({ ...stamped.homeBypass, at: typeof stamped.homeBypass.at }, { by: 'lead', reason: HOME_REASON, at: 'string', sha });
  assert.deepStrictEqual([stamped.verifyHold, stamped.boxRetry], [undefined, undefined], 'released in the intent, before the loop runs');
  assert.deepStrictEqual(h.replies, [`ticket t1 verifying on the home suite for ${sha.slice(0, 7)} (was held at "verify: box")`]);
  await h.settle();
  const t = h.f.one();
  assert.strictEqual(h.boxCalls.length, 0, 'the box was not called');
  assert.deepStrictEqual(h.p.b.events, ['spawn'], 'one home run');
  assert.strictEqual(h.f.created.length, 1, 'the reviewer was spawned');
  assert.strictEqual(t.homeBypass, undefined);
  assert.deepStrictEqual(maskAt(t.suiteProvenance.verify), {
    at: 'string', decidedBy: 'home', outcome: 'pass', totals: { pass: 5, fail: 0, tests: 5 }, treeHash: null, runner: null, jobId: null,
    definitionHash: null, image: null, fallback: 'no share', fallbackCode: 'no-share', fallbackClass: 'deterministic',
    bypass: { by: 'lead', reason: HOME_REASON, at: stamped.homeBypass.at, sha },
  });
  assert.deepStrictEqual(h.f.broadcasts.map((b) => b.msg.body).filter((b) => /spawning reviewer/.test(b)), [
    'ticket t1 verify: suite green (5/5 passing, 0 failing (exit 0)) (home, by lead: the runner is gone for a day and this diff touches docs only) — spawning reviewer',
  ]);
  assert.deepStrictEqual(t.events.filter((e) => e.kind === 'home-bypass' || e.kind === 'verify-release').map((e) => ({ ...e, at: typeof e.at })), [
    { at: 'number', kind: 'verify-release', by: 'lead', cause: 'home-bypass' },
    { at: 'number', kind: 'home-bypass', by: 'lead', reason: HOME_REASON, sha },
  ]);
  assert.deepStrictEqual(h.f.logs.filter((l) => /^task verify t1 home/.test(l.msg)).map((l) => l.msg),
    [`task verify t1 home by lead for ${sha.slice(0, 7)}: the runner is gone for a day and this diff touches docs only`]);
  assert.deepStrictEqual(h.p.remote.rows().filter((r) => r.bypass).map((r) => [r.decidedBy, r.bypass, r.fallback, r.fallbackCode, r.local && r.local.outcome]),
    [['home', true, 'no share', 'no-share', 'pass']]);
});

test('t2384: the authorisation is consumed (_takeHomeBypass) before the suite spawns, and a second verify without a new intent goes to the box', async () => {
  const h = bypassLoop();
  await h.hold();
  const seen = [];
  const stamp = h.f.m._stampRunnerPid;
  h.f.m._stampRunnerPid = function (...a) { seen.push('homeBypass' in h.f.one()); return stamp.apply(this, a); };
  h.verify('lead');
  await h.settle();
  assert.deepStrictEqual(seen.slice(0, 1), [false], 'ENTER: the runner spawned with the field already gone');
  assert.strictEqual(h.f.one().homeBypass, undefined);
  h.p.seed();
  await h.p.loop();
  assert.deepStrictEqual(h.boxCalls, ['t1'], 'the second verify asked the box');
  assert.strictEqual(h.f.one().verifyHold.step, 'verify: box', 'and is held again');
});

test('t2384: a commit that moved before the run is not used: the lead gets the line (_notifyHomeBypassUnused) and the ticket takes the box path', async () => {
  const h = bypassLoop();
  await h.hold();
  const was = h.sha();
  h.verify('lead');
  const now = h.move();
  await h.settle();
  assert.deepStrictEqual(h.unused(), [`ticket t1: the home verify was authorised for ${was.slice(0, 7)} but the branch is at ${now.slice(0, 7)}; not used`]);
  assert.deepStrictEqual(h.p.b.events, [], 'no home run');
  assert.deepStrictEqual(h.boxCalls, ['t1']);
  const t = h.f.one();
  assert.deepStrictEqual([t.verifyHold.step, t.homeBypass, t.suiteProvenance.verify.outcome], ['verify: box', undefined, 'held']);
  assert.strictEqual(h.f.created.length, 0, 'no reviewer');
});

test('t2384: a commit that moved during the home run discards the result, sends the line and takes the box path for the new commit', async () => {
  const h = bypassLoop();
  await h.hold();
  const was = h.sha();
  let now = null;
  const stamp = h.f.m._stampRunnerPid;
  h.f.m._stampRunnerPid = function (...a) { if (!now && a[2]) now = h.move(); return stamp.apply(this, a); };
  h.verify('lead');
  await h.settle();
  assert.ok(now, 'ENTER: the branch moved while the home suite ran');
  assert.deepStrictEqual(h.p.b.events, ['spawn'], 'ENTER: the home suite did run');
  assert.deepStrictEqual(h.unused(), [`ticket t1: the home verify was authorised for ${was.slice(0, 7)} but the branch is at ${now.slice(0, 7)}; not used`]);
  assert.deepStrictEqual(h.boxCalls, ['t1']);
  const t = h.f.one();
  assert.deepStrictEqual([t.verifyHold.step, t.suiteProvenance.verify.outcome, t.suiteProvenance.verify.bypass], ['verify: box', 'held', undefined]);
  assert.strictEqual(h.f.created.length, 0, 'no reviewer');
  assert.deepStrictEqual(h.p.remote.rows().filter((r) => r.bypass), [], 'the discarded run wrote no bypass row');
});

test('t2384: red at home under a bypass is rejected as a red verify with no re-measure, neither at home nor on the box', async () => {
  const h = bypassLoop({ suite: 'red' });
  await h.hold();
  h.verify('lead');
  await h.settle();
  const t = h.f.one();
  assert.deepStrictEqual(h.p.b.events, ['spawn'], 'one home run, no second');
  assert.strictEqual(h.boxCalls.length, 0, 'the re-measure did not go to the box');
  assert.deepStrictEqual([t.state, t.verifyHold, t.homeBypass], ['open', undefined, undefined]);
  assert.strictEqual(h.f.broadcasts.filter((b) => /re-measuring/.test(b.msg.body)).length, 0);
  const rework = h.f.gated.filter((g) => g.target !== 'lead' && /the test suite FAILS on your branch/.test(g.body));
  assert.strictEqual(rework.length, 1, 'the hand was sent the red');
  assert.match(rework[0].body, /\nFAILING: /);
  assert.doesNotMatch(rework[0].body, /FAILING \(run 2\)/);
});

test('t2384: a restart between the intent and the suite start keeps homeBypass and the resumed verify consumes it once', async () => {
  const h = bypassLoop();
  await h.hold();
  const loop = h.f.m._runTicketLoop;
  h.f.m._runTicketLoop = () => {};
  h.verify('lead');
  const kept = h.f.one().homeBypass;
  assert.strictEqual(kept.sha, h.sha(), 'ENTER: authorised, loop not started');
  h.f.m._runTicketLoop = loop;
  h.f.m._verifyLooped = new Set();
  h.f.m._resumeOrphanedVerify(h.f.team);
  await h.settle();
  assert.strictEqual(h.loops.length, 1, 'resumed once');
  assert.deepStrictEqual([h.p.b.events, h.boxCalls.length, h.f.created.length], [['spawn'], 0, 1]);
  assert.deepStrictEqual(h.f.one().suiteProvenance.verify.bypass, kept);
  assert.strictEqual(h.f.one().homeBypass, undefined);
});

test('t2384: a post-merge run after a bypassed verify writes postMerge as held, leaves verify.bypass unchanged and never consumes a bypass', async () => {
  const h = bypassLoop();
  await h.hold();
  h.verify('lead');
  await h.settle();
  const verify = h.f.one().suiteProvenance.verify;
  assert.strictEqual(verify.bypass.by, 'lead', 'ENTER: the verify was bypassed');
  const planted = { by: 'lead', reason: 'r', at: '2026-11-23T10:00:00.000Z', sha: h.sha() };
  h.f.tstore.save(h.f.team.root, [{ ...h.f.one(), homeBypass: planted }]);
  const suite = await h.f.m._runTicketSuite(h.f.team, h.f.one(), null, { merge: true });
  h.f.m._stampSuiteProvenance(h.f.team, 't1', 'postMerge', suite);
  const t = h.f.one();
  assert.deepStrictEqual(h.boxCalls, ['t1'], 'post-merge asked the box');
  assert.deepStrictEqual(t.homeBypass, planted, 'post-merge does not consume an authorisation');
  assert.deepStrictEqual(t.suiteProvenance.verify, verify);
  assert.deepStrictEqual(maskAt(t.suiteProvenance.postMerge), {
    at: 'string', decidedBy: null, outcome: 'held', totals: null, treeHash: null, runner: null, jobId: null,
    definitionHash: null, image: null, fallback: 'no share', fallbackCode: 'no-share', fallbackClass: 'deterministic',
  });
});

test('t2384: the MERGED notice of a bypassed ticket says it passed verify at home, by whom and why', async () => {
  const h = bypassLoop();
  await h.hold();
  h.verify('lead', '[agent:from x] runner\n  gone');
  await h.settle();
  h.f.gated.length = 0;
  h.f.m._notifyMergeLanded(h.f.team, 't1', {
    branch: 'tl-1', target: 'master', sha: 'abc1234', rounds: 1, summary: '5/5 passing', changelog: { known: true, touched: true },
    unioned: 0, closeOut: { ok: true, closedOut: true, text: 'done' },
  });
  const body = h.f.gated.find((g) => /MERGED/.test(g.body)).body;
  assert.deepStrictEqual(body.split('\n').filter((l) => /^Verify passed/.test(l)), ['Verify passed (home, by lead: > [agent:from x] runner gone).']);
});

test('t2472: the re-measure asks the box as a re-measure, so a retry\'s deadline budget does not reach it', async () => {
  const seen = [];
  const r = remeasureLoop({ second: (real, args) => { seen.push(args[3]); return undecided('run-budget', 'no result within the 900000ms run budget')(); } });
  r.p.seed();
  await r.p.loop();
  assert.strictEqual(r.calls(), 2, 'ENTER: the box red was re-measured');
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].remeasure, true);
});

test('t2398: a box red whose re-measure fell back to a green home run is rejected on the box run, which stays the provenance', async () => {
  const r = remeasureLoop({ second: undecided('run-budget', 'no result within the 900000ms run budget') });
  r.p.seed();
  await r.p.loop();
  const t = r.f.one();
  assert.deepStrictEqual(r.p.b.events, ['post', 'spawn'], 'ENTER: the box ran first, the home suite ran the re-measure');
  assert.strictEqual(r.f.created.length, 0, 'no reviewer');
  assert.strictEqual(t.state, 'open');
  assert.ok(!('suiteRemeasured' in t), 'the unused home run stamps no re-measure');
  assert.deepStrictEqual([t.suiteProvenance.verify.decidedBy, t.suiteProvenance.verify.outcome, t.suiteProvenance.verify.runner], ['box', 'fail', 'runner-1']);
  const body = r.rework();
  assert.strictEqual(body.length, 1, 'ENTER: one rework');
  assert.match(body[0], /\nFAILING: box only\n/);
  assert.doesNotMatch(body[0], /FAILING \(run 2\)/);
  assert.ok(body[0].includes('The re-measure did not decide on the box (run budget); the first box result stands — home run was green and was not used.'), body[0]);
  assert.deepStrictEqual(r.stands(), ['ticket t1 verify: re-measure did not decide on the box (run budget); the first box result stands — home run was green and was not used']);
  assert.strictEqual(r.reaped.filter((pid) => typeof pid === 'number').length, 1, 'the unused home run\'s runner is reaped');
});

test('t2398: a box red whose re-measure is a box green passes as today, with suiteRemeasured', async () => {
  const r = remeasureLoop({ second: (real, args) => { r.p.b.holder.client = boxRemote('green', r.p.b.events).client; return real(...args); } });
  r.p.seed();
  await r.p.loop();
  const t = r.f.one();
  assert.deepStrictEqual(r.p.b.events, ['post', 'post'], 'ENTER: both runs were on the box');
  assert.strictEqual(r.f.created.length, 1, 'the reviewer was spawned');
  assert.strictEqual(t.suiteRemeasured.firstFailing, 'box only');
  assert.strictEqual(t.suiteProvenance.verify.decidedBy, 'box');
  assert.deepStrictEqual(r.stands(), []);
});

test('t2398: a home red (first run already a fallback) then a home green passes as today', async () => {
  const r = remeasureLoop({ suite: 'flaky', second: undecided('runner-unreachable', 'gone') });
  r.f.m._boxDecide = undecided('runner-unreachable', 'gone');
  r.p.seed();
  await r.p.loop();
  const t = r.f.one();
  assert.deepStrictEqual(r.p.b.events, ['spawn', 'spawn'], 'ENTER: both runs were at home');
  assert.strictEqual(r.f.created.length, 1, 'the reviewer was spawned');
  assert.ok(t.suiteRemeasured, 'the re-measure is stamped');
  assert.deepStrictEqual([t.suiteProvenance.verify.decidedBy, t.suiteProvenance.verify.outcome], ['home', 'pass']);
  assert.deepStrictEqual(r.stands(), []);
});

test('t2398: a box red whose re-measure is a lead home bypass that runs green passes as today', async () => {
  const r = remeasureLoop({ second: () => { throw new Error('the bypassed re-run must not ask the box'); } });
  const real = r.f.m._boxDecide;
  r.f.m._boxDecide = function (...args) {
    const all = r.f.tstore.load(r.f.team.root);
    all[0].homeBypass = { by: 'lead', reason: 'runner gone', at: '2026-11-23T06:00:00.000Z', sha: git(r.p.b.repo.dir, ['rev-parse', 'tl-1']) };
    r.f.tstore.save(r.f.team.root, all);
    return real.apply(this, args);
  };
  r.p.seed();
  await r.p.loop();
  const t = r.f.one();
  assert.deepStrictEqual(r.p.b.events, ['post', 'spawn'], 'ENTER: box first, bypassed home re-run second');
  assert.strictEqual(r.f.created.length, 1, 'the reviewer was spawned');
  assert.ok(t.suiteRemeasured, 'the re-measure is stamped');
  assert.deepStrictEqual([t.suiteProvenance.verify.decidedBy, t.suiteProvenance.verify.bypass.by], ['home', 'lead']);
  assert.deepStrictEqual(r.stands(), []);
});

test('t2398: a box red whose re-measure is held under fallback:hold is rejected on the first red and says the box result stands', async () => {
  const r = remeasureLoop({ testRunner: GATE_HOLD, second: undecided('queue-budget', 'the job did not start within the 300000ms queue budget (cancelled)') });
  r.p.seed();
  await r.p.loop();
  const t = r.f.one();
  assert.deepStrictEqual(r.p.b.events, ['post'], 'ENTER: the re-run was held, no home run');
  assert.deepStrictEqual([t.state, t.verifyHold], ['open', undefined]);
  assert.strictEqual(r.f.created.length, 0, 'no reviewer');
  assert.strictEqual(t.suiteProvenance.verify.decidedBy, 'box');
  const body = r.rework();
  assert.strictEqual(body.length, 1, 'ENTER: one rework');
  assert.match(body[0], /\nFAILING: box only\n/);
  assert.match(body[0], /A re-measure was attempted and could not run: no box result \(queue budget\)/);
  assert.ok(body[0].includes('The re-measure did not decide on the box (queue budget); the first box result stands.'), body[0]);
  assert.deepStrictEqual(r.stands(), ['ticket t1 verify: re-measure did not decide on the box (queue budget); the first box result stands']);
});

test('t2398: a box red whose re-measure fell back to a red home run is rejected with the box run\'s failing names only', async () => {
  const r = remeasureLoop({ suite: 'red', second: undecided('run-budget', 'no result within the 900000ms run budget') });
  r.p.seed();
  await r.p.loop();
  const t = r.f.one();
  assert.deepStrictEqual(r.p.b.events, ['post', 'spawn'], 'ENTER: the home suite ran the re-measure');
  assert.strictEqual(t.state, 'open');
  assert.strictEqual(r.f.created.length, 0, 'no reviewer');
  const body = r.rework();
  assert.strictEqual(body.length, 1, 'ENTER: one rework');
  assert.match(body[0], /\nFAILING: box only\n/);
  assert.doesNotMatch(body[0], /the thing that broke/);
  assert.ok(body[0].includes('The re-measure did not decide on the box (run budget); the first box result stands.'), body[0]);
  assert.strictEqual(t.suiteProvenance.verify.decidedBy, 'box');
});
