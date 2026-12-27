'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');

const {
  ACCEPT, LANDED, addMergeTicket, bootLoop, boxMergeClient, commitOnBranch, earlierResult, git, hostHoldFor, holdFile, holdOf, leadVerb, mergeSubjects, mergeShaOf, mkRepo, plantRunner, trunkBranch, undecidedMerge,
} = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture } = require('./lib/merge-candidate-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { writeBox } = require('../team-box');
const { ticketStep } = require('../ticket-step');

const MIN = 60000;
const REFUSED = { unknown: 'runner refused the job: runner is restarting', res: null, record: null };

function scripted(c, said, { fallback = 'hold' } = {}) {
  const { f } = c;
  const start = Date.now();
  const s = { asked: 0, clock: start, waits: [], paused: [], caps: [], onWait: () => {}, onAsk: () => {}, pauseAt: 0, cancels: [], cancelOk: true };
  const green = boxMergeClient('green', []);
  const red = boxMergeClient('red', []);
  f.deps.getSuiteClient = () => ({
    ...green.client,
    run: async (o) => {
      s.asked += 1;
      s.caps.push(o.timeoutMs);
      s.onAsk(s);
      const now = said[Math.min(s.asked, said.length) - 1];
      if (now === 'refuse') return REFUSED;
      if (now === 'hang') return new Promise(() => {});
      if (typeof now === 'object') return now;
      return (now === 'red' ? red : green).client.run({ ...o, timeoutMs: undefined });
    },
    cancel: async (peer, id) => { s.cancels.push(id); return s.cancelOk ? { ok: true } : { ok: false, error: 'no answer' }; },
  });
  f.m._runnerPeerStatus = () => ({ id: 'p1', online: true, caps: ['suite'] });
  f.m._pickPool = async () => null;
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on', fallback };
  f.team.dir = mkTmpRoot('clodex-merge-retry-');
  writeBox(f.team.dir, green.def);
  f.m._boxRetryNow = () => s.clock;
  f.m._mergeRetryNow = () => s.clock;
  f.m._boxRetryRandom = () => 0.5;
  f.tstore.save(f.team.root, [{ ...f.one(), verdict: 'ACCEPT', mustFix: null, reviewRound: 1 }]);
  f.m._scheduleMergeRetry = (fn, ms) => {
    s.waits.push(ms);
    s.clock += ms;
    s.onWait(s);
    if (s.pauseAt && s.asked === s.pauseAt) s.paused.push(fn);
    else setImmediate(fn);
    return null;
  };
  s.minutes = () => Math.round((s.clock - start) / MIN);
  s.step = () => {
    const h = holdOf(c.repo);
    return ticketStep(f.one(), h && { state: h.state, ref: 'master', since: h.since, text: null }, null, s.clock).text;
  };
  return s;
}

async function until(done) {
  const deadline = Date.now() + 20000;
  for (let i = 0; !done() && Date.now() < deadline; i += 1) await new Promise(i < 200 ? setImmediate : (r) => { setTimeout(r, 5); });
  assert.ok(done(), 'the loop reached its wait');
}

function stopApp(c) {
  const cut = holdOf(c.repo);
  fs.writeFileSync(holdFile(c.repo), JSON.stringify({ ...cut, owner: { ...cut.owner, instance: 'stopped' } }));
  Object.assign(c.f.m, { _mergeChain: undefined, _mergePending: 0, _mergeHeld: [], _mergeTurns: undefined, _mergeAway: undefined });
}

const chained = (c) => Object.assign(c, { run: () => c.f.m._queueAutoMerge(c.f.team, 't1', LANDED, ACCEPT) });
const inChain = (c) => c.f.m._mergeHeld.map((h) => h.ticketId);
const resume = (s) => { s.pauseAt = 0; s.paused.splice(0).forEach((fn) => fn()); };

function otherTeam(c, suite) {
  const { f } = c;
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'other.txt', 'the other work\n');
  for (const dir of ['scripts', 'node_modules']) fs.mkdirSync(`${repo.dir}/${dir}`, { recursive: true });
  plantRunner(repo, suite);
  const team = { ...f.team, name: 'beta', lead: 'b-lead', root: repo.dir, dir: mkTmpRoot('clodex-merge-beta-'), testRunner: undefined, mergeLane: undefined };
  if (f.manifests) f.manifests.beta = team;
  f.seat('b-lead');
  f.tstore.save(repo.dir, [{ ...f.one(), id: 'b1', worktree: { path: `${repo.dir}/wt`, branch: 'tl-1', baseSha: repo.baseSha }, rounds: [1, 2, 3].map((round) => ({ round, headSha: git(repo.dir, ['rev-parse', 'tl-1']) })) }]);
  return { repo, team, row: () => f.tstore.load(repo.dir)[0], merge: () => f.m._queueAutoMerge(team, 'b1', LANDED, ACCEPT) };
}

const post = (said, how) => { const c = chained(undecidedMerge({}, { bootTeams: true })); return { c, s: scripted(c, said, how) }; };
const candidate = (said, how) => { const c = chained(candidateFixture(['green'], { bootTeams: true })); return { c, s: scripted(c, said, how) }; };

test('t3032: _boxDecideMerge — a post-merge suite the restarting runner refuses is asked again, and an accept on the second attempt closes the ticket with no escalation', async () => {
  const { c, s } = post(['refuse', 'green']);
  const seen = [];
  s.onAsk = () => {
    const record = holdOf(c.repo);
    fs.writeFileSync(holdFile(c.repo), JSON.stringify({ ...record, owner: { ...record.owner, deadline: 1 } }));
  };
  s.onWait = () => seen.push([holdOf(c.repo).state, holdOf(c.repo).owner.deadline > Date.now() + 111 * MIN, s.step(), c.f.esc().length, c.f.one().mergeError, c.f.m.inFlightMerges(), c.f.m._mergePending]);
  await c.run();
  assert.deepStrictEqual(seen[0], ['verifying', true, 'merged: runner restarting, retry 1 of 6 (30s)', 0, undefined, [], 0]);
  assert.deepStrictEqual([s.asked, s.minutes(), c.homeRuns, c.f.esc().length, holdOf(c.repo), c.f.landed().length], [2, 1, [], 0, null, 1]);
  assert.deepStrictEqual([c.f.one().mergeRetry, c.f.one().suiteProvenance.postMerge.decidedBy], [undefined, 'box']);
});

test('t3032: refusals to the cap of six retries over 57 minutes end in the fallback:hold escalation', async () => {
  const { c, s } = post(['refuse']);
  await c.run();
  assert.deepStrictEqual([s.asked, s.minutes(), c.homeRuns, c.f.esc().length], [7, 57, [], 1]);
  const { state, cause, runs } = holdOf(c.repo);
  assert.deepStrictEqual([state, cause.code, runs.length, c.f.one().mergeError, c.f.one().mergeRetry], ['unverified', 'runner-undecided', 1, 'unverified', undefined]);
  assert.strictEqual(cause.detail, 'the runner did not decide (runner restart): runner refused the job: runner is restarting (asked again 6 times over 57 min), and the team is set to fallback:hold, so the suite was not run on this host');
});

test('t3032: refusals to the cap with fallback:home run the suite here, once, and it decides; its red is measured again without a second round of retries', async () => {
  const { c, s } = post(['refuse'], { fallback: 'home' });
  await c.run();
  assert.deepStrictEqual([s.asked, s.minutes(), c.homeRuns, c.f.esc().length, holdOf(c.repo), c.f.landed().length], [7, 57, [c.repo.dir], 0, null, 1]);
  const d = chained(undecidedMerge({}, { homes: ['red', 'green'] }));
  const t = scripted(d, ['refuse'], { fallback: 'home' });
  await d.run();
  assert.deepStrictEqual([t.asked, t.minutes(), d.homeRuns.length, d.f.landed().length], [8, 57, 2, 1]);
});

test('t3032: a red the runner decides on the second attempt reverts the merge like any runner red', async () => {
  const { c, s } = post(['refuse', 'red']);
  await earlierResult(c.repo, []);
  await c.run();
  assert.deepStrictEqual([s.asked, s.minutes(), c.homeRuns, c.f.one().mergeError, holdOf(c.repo), c.f.one().mergeRetry], [2, 1, [], 'suite', null, undefined]);
  assert.match(c.f.esc()[0].body, /FAILING: box only\n/);
});

test('t3032: a result with no retryable code is not asked for again', async () => {
  const { c, s } = post([{ unknown: 'cancelled on runner', res: null, record: null }]);
  await c.run();
  assert.deepStrictEqual([s.asked, s.waits, c.f.esc().length], [1, [], 1]);
});

test('t3032: task verify on a hold retries too, and starts its own count', async () => {
  const { c, s } = post(['refuse', 'refuse', 'refuse', 'refuse', 'refuse', 'refuse', 'refuse', 'refuse', 'green']);
  await c.run();
  assert.deepStrictEqual([s.asked, holdOf(c.repo).state], [7, 'unverified'], 'ENTER: held once the retries were spent');
  const steps = new Set();
  s.onWait = () => steps.add(s.step().replace(/ \([^()]*\)$/, ''));
  await leadVerb(c.f, 'verify');
  assert.deepStrictEqual([s.asked, [...steps], holdOf(c.repo), c.f.landed().length], [9, ['merged: runner restarting, retry 1 of 6'], null, 1]);
});

for (const [name, tail, asked, escalated, landed] of [
  ['a green on the next attempt closes the ticket', ['green'], 3, 0, 1],
  ['refusals go on to the same cap of six', ['refuse'], 7, 1, 0],
]) {
  test(`t3032: _normaliseDeadHold — a post-merge wait cut by an app restart is taken up at boot with its count, with no escalation of its own: ${name}`, async () => {
    const { c, s } = post(['refuse', 'refuse', ...tail]);
    s.pauseAt = 2;
    c.run();
    await until(() => s.paused.length);
    const { mergeRetry, mergeWaiting } = c.f.one();
    assert.deepStrictEqual([mergeRetry.attempts, mergeRetry.code, mergeWaiting, s.step()], [1, 'runner-restart', 'merging', 'merged: runner restarting, retry 2 of 6 (2m)'], 'ENTER: it waits for the second retry');
    const sha = c.f.masterHead();
    stopApp(c);
    s.pauseAt = 0;
    const steps = [];
    s.onWait = () => { if (holdOf(c.repo).state === 'verifying') steps.push([s.step().replace(/ \([^()]*\)$/, ''), c.f.esc().length, c.f.m._mergePending]); };
    await bootLoop(c.f);
    await until(() => c.f.landed().length + c.f.esc().length > 0);
    await c.f.m._mergeChain;
    assert.deepStrictEqual(steps[0], ['merged: runner restarting, retry 2 of 6', 0, 0]);
    assert.deepStrictEqual([s.asked, c.f.esc().length, c.f.landed().length, c.homeRuns, c.f.masterHead(), mergeSubjects(c.repo)], [asked, escalated, landed, [], sha, ['Merge t1']]);
    assert.deepStrictEqual(c.f.gated.filter((g) => /again by itself, once/.test(g.body)), []);
  });
}

for (const [lane, step] of [['post', post], ['candidate', candidate]]) {
  test(`t3032: attempts of five minutes each leave room for five retries, all started inside the 75 minutes: ${lane}`, async () => {
    const { c, s } = step(['refuse']);
    const start = s.clock;
    const asks = [];
    s.onAsk = () => { asks.push((s.clock - start) / MIN); s.clock += 5 * MIN; };
    await c.run();
    assert.deepStrictEqual(asks, [0, 6, 13, 22, 42, 62]);
    assert.deepStrictEqual([s.minutes(), c.f.esc().length, c.f.one().mergeRetry], [67, 1, undefined]);
    assert.match(c.f.esc()[0].body, /\(asked again 5 times over 62 min\)/);
  });
}

test('t3032: a wait that a pending restart carries past the 75 minutes ends without asking the runner', async () => {
  const { c, s } = post(['refuse', 'green']);
  const hold = hostHoldFor(c.f);
  s.onWait = () => {
    if (s.waits.length === 1) hold.onWaitEvent({ phase: 'armed', requesters: ['lead'] });
    if (s.minutes() >= 76) delete c.f.deps.hostHold;
  };
  await c.run();
  assert.deepStrictEqual([s.asked, s.minutes(), holdOf(c.repo).cause.code, c.f.esc().length, c.f.one().mergeRetry], [1, 76, 'runner-undecided', 1, undefined]);
  assert.match(holdOf(c.repo).cause.detail, /runner is restarting \(asked again 0 times over 76 min\)/);
});

test('t3032: a wait taken up more than 75 minutes after the first attempt ends without asking the runner', async () => {
  const { c, s } = post(['refuse', 'refuse', 'green']);
  s.pauseAt = 2;
  c.run();
  await until(() => s.paused.length);
  stopApp(c);
  s.pauseAt = 0;
  s.clock += 120 * MIN;
  await bootLoop(c.f);
  await until(() => c.f.landed().length + c.f.esc().length > 0);
  await c.f.m._mergeChain;
  assert.deepStrictEqual([s.asked, holdOf(c.repo).state, holdOf(c.repo).cause.code, c.f.esc().length, c.f.landed().length, c.f.one().mergeRetry], [2, 'unverified', 'runner-undecided', 1, 0, undefined]);
  assert.match(holdOf(c.repo).cause.detail, /the 75 min for asking the runner again passed during the wait \(asked again 1 time over 12\d min\)/);
});

test('t3032: _normaliseDeadHold — an app that stops while a retry has the runner leaves a crash hold: one run by itself, which keeps the count, then the lead is told', async () => {
  const { c, s } = post(['refuse', 'hang']);
  c.f.deps.boxDecideTimers = { setTimeout: () => null, clearTimeout: () => {} };
  c.run();
  await until(() => s.asked === 2);
  assert.deepStrictEqual([c.f.one().mergeRetry.attempts, c.f.one().mergeRetry.asking, c.f.esc().length], [0, true, 0], 'ENTER: the first retry is on the runner');
  stopApp(c);
  await bootLoop(c.f);
  await until(() => s.asked === 3);
  assert.deepStrictEqual([holdOf(c.repo).auto, holdOf(c.repo).cause.code, c.f.one().mergeRetry.attempts, c.f.esc().length], [{ crash: 1 }, 'crash', 0, 1]);
  assert.match(c.f.esc()[0].body, /while it ran the suite on the test runner again \(retry 1 of 6\)/);
  assert.match(c.f.esc()[0].body, /The loop now runs the suite on master again by itself, once/);
  stopApp(c);
  await bootLoop(c.f);
  await until(() => c.f.esc().length === 2);
  for (let i = 0; i < 200; i += 1) await new Promise(setImmediate);
  assert.deepStrictEqual([s.asked, holdOf(c.repo).state, holdOf(c.repo).cause.code, holdOf(c.repo).auto], [3, 'unverified', 'crash', { crash: 1 }]);
  assert.ok(!/again by itself/.test(c.f.esc()[1].body), c.f.esc()[1].body);
});

test('t3032: _verifyLandedMerge — task verify home after a cut retry does not show the old count', async () => {
  const { c, s } = post(['refuse', 'refuse', 'green']);
  s.pauseAt = 2;
  c.run();
  await until(() => s.paused.length);
  stopApp(c);
  assert.strictEqual(c.f.one().mergeRetry.attempts, 1, 'ENTER: the count outlived the run');
  const real = c.f.m._runTicketSuite;
  const steps = [];
  c.f.m._runTicketSuite = function (...a) { steps.push([s.step(), c.f.one().mergeRetry]); return real.apply(this, a); };
  await leadVerb(c.f, 'verify', { home: true, body: 'the runner is down' });
  assert.deepStrictEqual(steps.map(([text, retry]) => [text.replace(/ \([^()]*\)$/, ''), retry]), [['merged: verifying on master', undefined]]);
  assert.deepStrictEqual([s.asked, c.homeRuns.length, holdOf(c.repo)], [2, 1, null]);
});

test('t3032: _waitRunnerRetry — a restart asked for during the wait is not held by it, and the runner is asked only once that restart is off', async () => {
  const { c, s } = post(['refuse', 'green']);
  const hold = hostHoldFor(c.f);
  const seen = [];
  s.onWait = () => {
    if (s.waits.length === 1) hold.onWaitEvent({ phase: 'armed', requesters: ['lead'] });
    if (s.waits.length === 6) { seen.push(s.asked, hold.active(), c.f.m.inFlightRestartHolds()); delete c.f.deps.hostHold; }
  };
  await c.run();
  assert.deepStrictEqual(seen, [1, true, []]);
  assert.deepStrictEqual([s.asked, c.f.esc().length, c.f.landed().length], [2, 0, 1]);
});

for (const [lane, step, text] of [['post', post, 'merged: runner restarting, retry 1 of 6'], ['candidate', candidate, 'accepted: runner restarting, retry 1 of 6']]) {
  test(`t3032: _endMergeTurn — while a merge waits to ask its runner again, another team merges, closes out and verifies its own hold: ${lane} lane`, async () => {
    const { c, s } = step(['refuse', 'green']);
    const b = otherTeam(c, 'crash');
    await b.merge();
    assert.deepStrictEqual([holdOf(b.repo).state, b.row().mergeError], ['unverified', 'unverified'], 'ENTER: the other trunk carries an unverified merge');
    const d = otherTeam(c, 'green');
    s.pauseAt = 1;
    const ran = c.run();
    await until(() => s.paused.length);
    const mine = holdOf(c.repo);
    await d.merge();
    plantRunner(b.repo, 'green');
    await leadVerb(c.f, 'verify', { id: 'b1', team: b.team });
    assert.deepStrictEqual([mergeSubjects(d.repo), !!d.row().closedOut, holdOf(b.repo), !!b.row().closedOut], [['Merge b1'], true, null, true]);
    assert.deepStrictEqual([s.asked, s.step().replace(/ \([^()]*\)$/, ''), !!c.f.one().closedOut, holdOf(c.repo)], [1, text, false, mine]);
    resume(s);
    await ran;
    assert.deepStrictEqual([s.asked, !!c.f.one().closedOut, holdOf(c.repo), c.f.m._mergePending, c.f.m._mergesInHand()], [2, true, null, 0, []]);
  });
}

test('t3032: _mergesInHand — a merge that waits for its runner still counts as going on for a promotion and for its cancel', async () => {
  const { c, s } = post(['refuse', 'green']);
  s.pauseAt = 1;
  const ran = c.run();
  await until(() => s.paused.length);
  assert.deepStrictEqual([inChain(c), c.f.m._mergesInHand().map((h) => h.ticketId)], [[], ['t1']]);
  const said = [];
  const row = { ...c.f.one(), promotion: { staging: 'stage-1' } };
  c.f.tstore.save(c.f.team.root, [row]);
  await c.f.m._cancelPromotion(c.f.m.sessions.get('lead'), c.f.team, [row], row, 'not now', (m) => said.push(m), () => {});
  c.f.tstore.save(c.f.team.root, [{ ...row, promotion: undefined, staging: 'stage-1' }]);
  await c.f.m._promoteStaging({ ...c.f.team, staging: 'stage-1' }, (m) => said.push(m));
  assert.match(said[0], /^error: promotion t1 is on the merge chain now/);
  assert.match(said[1], /^error: the staging merge of t1 is in flight on the merge chain/);
  const { staging, promotion, ...back } = c.f.one();
  c.f.tstore.save(c.f.team.root, [back]);
  resume(s);
  await ran;
  assert.strictEqual(c.f.landed().length, 1);
});

test('t3032: _parkHeldMerge — a second ticket on the same trunk waits behind a merge that waits for its runner, and merges once that one settles', async () => {
  const { c, s } = post(['refuse', 'green']);
  trunkBranch(c.repo, 2);
  addMergeTicket(c.f, c.repo, 't2', 'tl-2');
  s.pauseAt = 1;
  const ran = c.run();
  await until(() => s.paused.length);
  const sha = c.f.masterHead();
  await c.f.m._queueAutoMerge(c.f.team, 't2', LANDED, ACCEPT);
  const t2 = c.f.one('t2');
  assert.deepStrictEqual([t2.mergeWaiting, t2.mergeWaitingHold.live, c.f.masterHead(), c.f.esc().length], ['trunk-held', true, sha, 0]);
  assert.strictEqual(ticketStep(t2, null, null, t2.lastActivityAt).text.replace(/ \([^()]*\)$/, ''), "accepted: waiting on t1's merge, which is being verified");
  resume(s);
  await ran;
  await until(() => c.f.one('t2').closedOut);
  await c.f.m._mergeChain;
  assert.deepStrictEqual([mergeSubjects(c.repo), !!c.f.one().closedOut, c.f.esc().length, holdOf(c.repo), s.asked], [['Merge t2', 'Merge t1'], true, 0, null, 3]);
});

test('t3032: _takeMergeTurn — a due retry takes its turn behind the merge that runs, keeps its hold alive there, and gives the turn up to a restart', async () => {
  const { c, s } = post(['refuse', 'green']);
  s.pauseAt = 1;
  const ran = c.run();
  await until(() => s.paused.length);
  let open = null;
  c.f.m._onMergeChain({ team: 'gamma', ticketId: 't8' }, 'another merge', () => new Promise((r) => { open = r; }));
  resume(s);
  await until(() => inChain(c).length === 2);
  assert.deepStrictEqual([inChain(c), s.asked, c.f.m.inFlightMerges().length], [['t8', 't1'], 1, 2]);
  const record = holdOf(c.repo);
  fs.writeFileSync(holdFile(c.repo), JSON.stringify({ ...record, owner: { ...record.owner, deadline: 1 } }));
  await until(() => holdOf(c.repo).owner.deadline > Date.now() + 111 * MIN);
  hostHoldFor(c.f).onWaitEvent({ phase: 'armed', requesters: ['lead'] });
  await until(() => inChain(c).length === 1);
  assert.deepStrictEqual([inChain(c), s.asked], [['t8'], 1]);
  delete c.f.deps.hostHold;
  await until(() => inChain(c).length === 2);
  open();
  await ran;
  assert.deepStrictEqual([s.asked, c.f.landed().length, c.f.m._mergePending, c.f.esc().length], [2, 1, 0, 0]);
});

for (const [lane, step] of [['post', post], ['candidate', candidate]]) {
  test(`t3408: _takeMergeTurn — a due retry that waited 90 minutes behind another merge still asks the runner, and the ticket lands: ${lane} lane`, async () => {
    const { c, s } = step(['refuse', 'green']);
    s.pauseAt = 1;
    const ran = c.run();
    await until(() => s.paused.length);
    let open = null;
    c.f.m._onMergeChain({ team: 'gamma', ticketId: 't8' }, 'another merge', () => new Promise((r) => { open = r; }));
    resume(s);
    await until(() => s.minutes() > 90);
    assert.deepStrictEqual([inChain(c), s.asked], [['t8', 't1'], 1], 'ENTER: the retry is past its 75 minutes in the queue');
    open();
    await ran;
    assert.deepStrictEqual([s.asked, c.f.landed().length, c.f.esc().length, c.f.one().mergeRetry], [2, 1, 0, undefined]);
  });
}

test('t3408: _boxDecideMerge — a retry already due at boot does not count the queue of that boot', async () => {
  const { c, s } = candidate(['refuse', 'green']);
  s.pauseAt = 1;
  c.run();
  await until(() => s.paused.length);
  let open = null;
  c.f.m._onMergeChain({ team: 'gamma', ticketId: 't8' }, 'another merge', () => new Promise((r) => { open = r; }));
  bootLoop(c.f);
  await until(() => inChain(c).length === 2);
  s.clock += 90 * MIN;
  open();
  await until(() => c.f.landed().length + c.f.esc().length > 0);
  await c.f.m._mergeChain;
  assert.deepStrictEqual([s.asked, c.f.landed().length, c.f.esc().length], [2, 1, 0]);
});

test('t3408: _waitRunnerRetry — a restart that waits while the retry is queued counts again from the moment it is seen', async () => {
  const { c, s } = post(['refuse', 'green']);
  s.pauseAt = 1;
  const ran = c.run();
  await until(() => s.paused.length);
  const { since } = c.f.one().mergeRetry;
  let open = null;
  let armedAt = null;
  let moved = null;
  c.f.m._onMergeChain({ team: 'gamma', ticketId: 't8' }, 'another merge', () => new Promise((r) => { open = r; }));
  s.onWait = () => {
    if (armedAt === null && s.minutes() >= 40) {
      hostHoldFor(c.f).onWaitEvent({ phase: 'armed', requesters: ['lead'] });
      armedAt = s.minutes();
    } else if (armedAt !== null && moved === null) moved = (c.f.one().mergeRetry.since - since) / MIN;
    else if (armedAt !== null && s.minutes() > armedAt + 76 && c.f.deps.hostHold) {
      delete c.f.deps.hostHold;
      open();
    }
  };
  resume(s);
  await ran;
  assert.deepStrictEqual([armedAt, moved, s.asked, c.f.landed().length, holdOf(c.repo).cause.code], [40, 38.5, 1, 0, 'runner-undecided']);
});

const CAP_50 = 3000000;
const raised = (c) => { c.f.manifests[c.f.team.name] = { ...c.f.team, testRunner: { ...c.f.team.testRunner, runMs: 4500000 } }; };

test('t3408: _boxDecideMerge — a time limit raised during a red first run is the one of run 2 in the candidate lane, and its checkout is claimed for that long', async () => {
  const { c, s } = candidate(['red', 'green']);
  c.f.team.testRunner.runMs = CAP_50;
  const { ownerFile } = await c.f.m._candidateScratch(c.f.team, 't1');
  const ends = [];
  s.onAsk = () => { ends.push(JSON.parse(fs.readFileSync(ownerFile, 'utf8')).owner.deadline); if (s.asked === 1) raised(c); };
  await c.run();
  assert.deepStrictEqual([s.caps, c.f.landed().length], [[3000000, 4500000], 1]);
  const more = (ends[1] - ends[0]) / MIN;
  assert.ok(more >= 50 && more < 51, `two runs of 25 minutes more each: ${more}`);
});

test('t3408: _boxDecideMerge — a time limit raised during a red post-merge run is the one of the pre-merge run, and the hold lasts as long', async () => {
  const { c, s } = post(['red', 'green']);
  c.f.team.testRunner.runMs = CAP_50;
  const ends = [];
  s.onAsk = () => { ends.push(holdOf(c.repo).owner.deadline); if (s.asked === 1) raised(c); };
  await c.run();
  assert.deepStrictEqual([s.caps, c.f.one().mergeError], [[3000000, 4500000], 'suite']);
  const more = (ends[1] - ends[0]) / MIN;
  assert.ok(more >= 25 && more < 26, `the hold lasts 25 minutes more: ${more}`);
});

test('t3408: _boxDecideMerge — once the retries are spent, the second run asks with the time limit in force then', async () => {
  const c = chained(undecidedMerge({}, { homes: ['red', 'green'], bootTeams: true }));
  const s = scripted(c, ['refuse'], { fallback: 'home' });
  c.f.team.testRunner.runMs = CAP_50;
  s.onAsk = () => { if (s.asked === 7) raised(c); };
  await c.run();
  assert.deepStrictEqual([s.caps, c.homeRuns.length], [[3000000, 3000000, 3000000, 3000000, 3000000, 3000000, 3000000, 4500000], 2]);
});

test('t3408: _runnerGateNow — a manifest of the same name on another root lends no runner', () => {
  const { c } = post(['green']);
  assert.strictEqual(c.f.m._runnerGateNow(c.f.team).peer, 'runner-1', 'ENTER: its own manifest does');
  c.f.manifests[c.f.team.name] = { ...c.f.team, root: '/elsewhere', testRunner: { ...c.f.team.testRunner, peer: 'runner-9' } };
  assert.strictEqual(c.f.m._runnerGateNow(c.f.team).peer, 'runner-1');
});

test('t3408: _boxDecideMerge — a give-up after a stopped-app gap says when the runner was last asked and that it was not asked since', async () => {
  const { c, s } = post(['refuse', 'refuse', 'green']);
  const asks = [];
  s.onAsk = () => asks.push(new Date(s.clock).toISOString());
  s.pauseAt = 2;
  c.run();
  await until(() => s.paused.length);
  stopApp(c);
  s.pauseAt = 0;
  s.clock += 120 * MIN;
  await bootLoop(c.f);
  await until(() => c.f.esc().length > 0);
  await c.f.m._mergeChain;
  assert.strictEqual(asks.length, 2, 'ENTER: it gave up without a third ask');
  const said = `(asked again 1 time over 122 min); the runner was last asked at ${asks[1]} and was not asked since`;
  assert.ok(holdOf(c.repo).cause.detail.includes(said), holdOf(c.repo).cause.detail);
  assert.ok(c.f.esc()[0].body.includes(said), c.f.esc()[0].body);
});

test('t3032: a reject of a candidate whose due retry waits its turn ends it at once; a restamp of the chain leaves its row alone', async () => {
  const { c, s } = candidate(['refuse']);
  s.pauseAt = 1;
  let ended = false;
  c.run().then(() => { ended = true; });
  await until(() => s.paused.length);
  let open = null;
  c.f.m._onMergeChain({ team: 'gamma', ticketId: 't8' }, 'another merge', () => new Promise((r) => { open = r; }));
  resume(s);
  await until(() => inChain(c).length === 2);
  c.f.m._restampMergesAhead();
  assert.deepStrictEqual([c.f.one().mergeWaiting, s.step().replace(/ \([^()]*\)$/, '')], ['testing-candidate', 'accepted: runner restarting, retry 1 of 6']);
  c.f.m._taskReject(c.f.m.sessions.get('lead'), c.f.team, { type: 'task', sub: 'reject', id: 't1', body: 'another way' }, () => {});
  await until(() => ended);
  assert.deepStrictEqual([inChain(c), s.asked, c.f.one().state, c.f.one().mergeRetry, c.scratch()], [['t8'], 1, 'open', undefined, [1, 0]]);
  open();
  await c.f.m._mergeChain;
  assert.strictEqual(c.f.m._mergePending, 0);
});

test('t3032: a trunk that moves during a candidate wait has the merge built again on the new tip, with the count kept and one rebuild used however often it moves', async () => {
  const { c, s } = candidate(['refuse', 'refuse', 'refuse', 'green']);
  const asks = [];
  s.onAsk = () => {
    const { mergeCandidate, mergeRetry } = c.f.one();
    asks.push([c.built.length, (mergeCandidate || {}).rebuilds, mergeRetry && mergeRetry.attempts]);
    if (s.asked < 4) s.moveDue = true;
  };
  s.onWait = () => { if (s.moveDue) { s.moveDue = false; c.operatorCommit(`moved-${s.asked}.txt`); } };
  await c.run();
  assert.deepStrictEqual(asks, [[1, undefined, undefined], [2, 1, 0], [3, 1, 1], [4, 1, 2]]);
  assert.deepStrictEqual([s.minutes(), c.published.length, c.f.esc().length, c.f.landed().length, c.f.one().mergeRetry], [7, 1, 0, 1, undefined]);
  assert.strictEqual(c.published[0].base, c.published[0].trunk);
});

test('t3032: _runnerGateNow — a runner gate turned off during the wait ends it, and the suite runs here', async () => {
  const { c, s } = post(['refuse'], { fallback: 'home' });
  s.onWait = () => { c.f.team.testRunner = { ...c.f.team.testRunner, gate: 'off' }; };
  await c.run();
  assert.deepStrictEqual([s.asked, s.waits.length, c.homeRuns.length, c.f.landed().length], [1, 1, 1, 1]);
});

test('t3032: a job of the last attempt that is not confirmed cancelled is cancelled before the runner is asked again', async () => {
  const { c, s } = post([{ unknown: 'runner restarted', res: null, record: { jobId: 'j1' } }, 'green']);
  s.cancelOk = false;
  s.onWait = () => { if (s.cancels.length === 2) s.cancelOk = true; };
  await c.run();
  assert.deepStrictEqual([s.asked, s.cancels, s.minutes(), c.f.landed().length], [2, ['j1', 'j1', 'j1'], 3, 1]);
});

test('t3032: _stampMergeRetry — a reject during a post-merge wait leaves the landed merge to its suite, as it does during the run', async () => {
  const { c, s } = post(['refuse', 'green']);
  s.onWait = () => { if (s.waits.length === 1) c.f.m._taskReject(c.f.m.sessions.get('lead'), c.f.team, { type: 'task', sub: 'reject', id: 't1', body: 'not yet' }, () => {}); };
  await c.run();
  const row = c.f.one();
  assert.deepStrictEqual([s.asked, row.state, row.mergeRetry, holdOf(c.repo), mergeShaOf(c.repo)], [2, 'open', undefined, null, c.f.masterHead()]);
});

test('t3032: in the candidate lane a refusal and then an accept publishes the tested merge with no escalation', async () => {
  const { c, s } = candidate(['refuse', 'green']);
  const seen = [];
  s.onWait = () => seen.push([s.step(), holdOf(c.repo), c.f.masterHead() === c.before]);
  await c.run();
  assert.deepStrictEqual(seen[0], ['accepted: runner restarting, retry 1 of 6 (30s)', null, true]);
  assert.deepStrictEqual([s.asked, s.minutes(), c.runs, c.f.esc().length, c.published.length, c.f.landed().length, c.f.one().mergeRetry], [2, 1, [], 0, 1, 1, undefined]);
});

for (const [fallback, homeRuns, escalated, landed] of [['hold', 0, 1, 0], ['home', 1, 0, 1]]) {
  test(`t3032: in the candidate lane refusals to the cap end as fallback:${fallback} says`, async () => {
    const { c, s } = candidate(['refuse'], { fallback });
    await c.run();
    assert.deepStrictEqual([s.asked, s.minutes(), c.candidateRuns().length, c.f.esc().length, c.f.landed().length], [7, 57, homeRuns, escalated, landed]);
    assert.deepStrictEqual([c.f.one().mergeError, c.f.one().mergeRetry], [landed ? undefined : 'candidate-undecided', undefined]);
  });
}

test('t3032: in the candidate lane a red the runner decides on the second attempt is measured again and sent back', async () => {
  const { c, s } = candidate(['refuse', 'red', 'red', 'green']);
  await c.run();
  assert.deepStrictEqual([s.asked, s.minutes(), c.f.one().state, c.f.one().reworkRound, c.f.masterHead(), c.f.one().mergeRetry], [4, 1, 'open', 1, c.before, undefined]);
});

test('t3032: a candidate wait cut by an app restart is taken up at boot with its count', async () => {
  const { c, s } = candidate(['refuse']);
  s.pauseAt = 2;
  c.run();
  await until(() => s.paused.length);
  assert.deepStrictEqual([c.f.one().mergeRetry.attempts, c.f.one().mergeWaiting], [1, 'testing-candidate'], 'ENTER: it waits for the second retry');
  s.pauseAt = 0;
  const steps = [];
  s.onWait = () => steps.push([s.step().replace(/ \([^()]*\)$/, ''), c.f.esc().length, c.f.m._mergePending]);
  await bootLoop(c.f);
  await until(() => c.f.esc().length > 0);
  await c.f.m._mergeChain;
  assert.deepStrictEqual([steps[0], s.asked, c.f.esc().length, c.f.masterHead()], [['accepted: runner restarting, retry 2 of 6', 0, 0], 7, 1, c.before]);
});

for (const [verb, state] of [['reject', 'open'], ['respec', 'open'], ['cancel', 'cancelled']]) {
  test(`t3032: a ${verb} during a candidate wait ends it at once`, async () => {
    const { c, s } = candidate(['refuse']);
    s.pauseAt = 1;
    let ended = false;
    c.run().then(() => { ended = true; });
    await until(() => s.paused.length);
    const call = { reject: '_taskReject', respec: '_taskRespec', cancel: '_taskCancel' }[verb];
    c.f.m[call](c.f.m.sessions.get('lead'), c.f.team, { type: 'task', sub: verb, id: 't1', body: 'another way' }, () => {});
    await until(() => ended);
    const row = c.f.one();
    assert.deepStrictEqual([s.asked, s.paused.length, row.state, row.mergeRetry, row.mergeWaiting, c.f.masterHead(), c.f.esc().length, c.scratch()], [1, 1, state, undefined, undefined, c.before, 0, [1, 0]]);
  });
}

test('t3032: a ticket closed out in the store during a candidate wait ends it at the next look', async () => {
  const { c, s } = candidate(['refuse']);
  s.onWait = () => { const all = c.f.tstore.load(c.f.team.root); all[0].closedOut = true; c.f.tstore.save(c.f.team.root, all); };
  await c.run();
  assert.deepStrictEqual([s.asked, s.waits.length, c.published, c.f.esc().length, c.f.one().mergeRetry], [1, 1, [], 0, undefined]);
});

test('t3032: a mergeRetry the board cannot mean is dropped on load, and a sound one is kept', () => {
  const { c } = post(['green']);
  const sound = { attempts: 1, of: 6, since: 5, nextAt: 9, code: 'runner-restart' };
  const kept = [sound, { ...sound, unconfirmed: { jobId: 'j1', peer: 'p1', wire: 'push' } }];
  const bad = [null, 'x', { ...sound, attempts: -1 }, { ...sound, nextAt: null }, { ...sound, unconfirmed: { jobId: 'j1' } }];
  const read = (mergeRetry) => { c.f.tstore.save(c.f.team.root, [{ ...c.f.one(), mergeRetry }]); return c.f.tstore.load(c.f.team.root)[0].mergeRetry; };
  assert.deepStrictEqual(kept.map(read), kept);
  assert.deepStrictEqual(bad.map(read), [undefined, undefined, undefined, undefined, undefined]);
});

test('t3034: _boxDecideMerge — once the gate is turned off during a wait, a second run of the same merge is not sent to that runner', async () => {
  const c = chained(undecidedMerge({}, { homes: ['red', 'green'] }));
  const s = scripted(c, ['refuse', 'green'], { fallback: 'home' });
  s.onWait = () => { s.off = true; };
  c.f.m._teamByName = (name) => (s.off && name === c.f.team.name ? { ...c.f.team, testRunner: { ...c.f.team.testRunner, gate: 'off' } } : c.f.team);
  await c.run();
  assert.deepStrictEqual([s.asked, c.homeRuns.length, c.f.landed().length], [1, 2, 1]);
});

test('t3034: _boxDecideMerge — a gate turned off while the trunk is looked at after a candidate wait ends in the run here', async () => {
  const { c, s } = candidate(['refuse', 'green'], { fallback: 'home' });
  const { gitWorktree } = c.f.deps;
  const real = gitWorktree.revParse;
  let looked = 0;
  gitWorktree.revParse = async (...a) => {
    const at = await real(...a);
    if (c.f.one().mergeRetry && s.waits.length && a[1] === 'refs/heads/master') { looked += 1; c.f.team.testRunner = { ...c.f.team.testRunner, gate: 'off' }; }
    return at;
  };
  await c.run();
  assert.ok(looked > 0, 'ENTER: the gate went off after the wait');
  assert.deepStrictEqual([s.asked, c.candidateRuns().length, c.f.esc().length, c.f.landed().length, c.f.one().mergeRetry], [1, 1, 0, 1, undefined]);
});

test('t3034: _runTicketSuiteOnce — a wait taken up at boot with the gate off runs here, and the row no longer shows a retry', async () => {
  const { c, s } = candidate(['refuse']);
  s.pauseAt = 1;
  c.run();
  await until(() => s.paused.length);
  assert.strictEqual(c.f.one().mergeRetry.attempts, 0, 'ENTER: it waits');
  c.f.team.testRunner = { ...c.f.team.testRunner, gate: 'off' };
  const seen = [];
  const { childProcess } = c.f.deps;
  const { spawn } = childProcess;
  childProcess.spawn = (...a) => { if (String((a[1] || [])[0]).endsWith('run-tests.js')) seen.push(c.f.one().mergeRetry); return spawn(...a); };
  await bootLoop(c.f);
  await until(() => c.f.landed().length > 0);
  assert.deepStrictEqual([seen, s.asked], [[undefined], 1]);
});

test('t3034: _autoMergeTicket — a rebuild that conflicts after the trunk moved during a wait leaves no retry on the row', async () => {
  const { c, s } = candidate(['refuse']);
  s.onWait = () => { if (s.waits.length === 1) commitOnBranch(c.repo.dir, 'master', 'work.txt', 'something else\n'); };
  await c.run();
  assert.deepStrictEqual([c.f.one().mergeError, c.f.one().mergeRetry, s.asked], ['merge', undefined, 1]);
});

test('t3034: _endMergeTurn — a candidate that leaves the chain to wait is no longer named by the ticket behind it', async () => {
  const { c, s } = candidate(['refuse', 'green']);
  trunkBranch(c.repo, 2);
  addMergeTicket(c.f, c.repo, 't2', 'tl-2', { mergeWaiting: 'queued' });
  const behind = () => (c.f.one('t2').mergeWaitingHold || {}).ticket;
  const seen = [];
  let open = null;
  s.onAsk = () => {
    if (s.asked > 1) return;
    c.f.m._onMergeChain({ team: 'gamma', ticketId: 't8', verify: true }, 'a verify', () => new Promise((r) => { open = r; }));
    c.f.m._queueAutoMerge(c.f.team, 't2', LANDED, ACCEPT);
    seen.push(behind());
  };
  s.pauseAt = 1;
  const ran = c.run();
  await until(() => s.paused.length);
  seen.push(behind());
  assert.deepStrictEqual(seen, ['t1', undefined]);
  open();
  resume(s);
  await ran;
  await c.f.m._mergeChain;
});
