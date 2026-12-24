'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');

const {
  bootLoop, boxMergeClient, earlierResult, hostHoldFor, holdFile, holdOf, leadVerb, mergeSubjects, mergeShaOf, undecidedMerge,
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
  const s = { asked: 0, clock: start, waits: [], paused: [], onWait: () => {}, onAsk: () => {}, pauseAt: 0, cancels: [], cancelOk: true };
  const green = boxMergeClient('green', []);
  const red = boxMergeClient('red', []);
  f.deps.getSuiteClient = () => ({
    ...green.client,
    run: async (o) => {
      s.asked += 1;
      s.onAsk(s);
      const now = said[Math.min(s.asked, said.length) - 1];
      if (now === 'refuse') return REFUSED;
      if (now === 'hang') return new Promise(() => {});
      if (typeof now === 'object') return now;
      return (now === 'red' ? red : green).client.run(o);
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
  for (let i = 0; i < 2000 && !done(); i += 1) await new Promise(setImmediate);
  for (let i = 0; i < 400 && !done(); i += 1) await new Promise((r) => { setTimeout(r, 5); });
  assert.ok(done(), 'the loop reached its wait');
}

function stopApp(c) {
  const cut = holdOf(c.repo);
  fs.writeFileSync(holdFile(c.repo), JSON.stringify({ ...cut, owner: { ...cut.owner, instance: 'stopped' } }));
}

const post = (said, how) => { const c = undecidedMerge({}, { bootTeams: true }); return { c, s: scripted(c, said, how) }; };
const candidate = (said, how) => { const c = candidateFixture(['green'], { bootTeams: true }); return { c, s: scripted(c, said, how) }; };

test('t3032: _boxDecideMerge — a post-merge suite the restarting runner refuses is asked again, and an accept on the second attempt closes the ticket with no escalation', async () => {
  const { c, s } = post(['refuse', 'green']);
  const seen = [];
  s.onAsk = () => {
    const record = holdOf(c.repo);
    fs.writeFileSync(holdFile(c.repo), JSON.stringify({ ...record, owner: { ...record.owner, deadline: 1 } }));
  };
  s.onWait = () => seen.push([holdOf(c.repo).state, holdOf(c.repo).owner.deadline > Date.now() + 111 * MIN, s.step(), c.f.esc().length, c.f.one().mergeError, c.f.m.inFlightMerges()]);
  await c.run();
  assert.deepStrictEqual(seen[0], ['verifying', true, 'merged: runner restarting, retry 1 of 6 (30s)', 0, undefined, []]);
  assert.deepStrictEqual([s.asked, s.minutes(), c.homeRuns, c.f.esc().length, holdOf(c.repo), c.f.landed().length], [2, 1, [], 0, null, 1]);
  assert.deepStrictEqual([c.f.one().mergeRetry, c.f.one().suiteProvenance.postMerge.decidedBy], [undefined, 'box']);
});

test('t3032: refusals to the cap of six retries over 45 minutes end in the fallback:hold escalation', async () => {
  const { c, s } = post(['refuse']);
  await c.run();
  assert.deepStrictEqual([s.asked, s.minutes(), c.homeRuns, c.f.esc().length], [7, 45, [], 1]);
  const { state, cause, runs } = holdOf(c.repo);
  assert.deepStrictEqual([state, cause.code, runs.length, c.f.one().mergeError, c.f.one().mergeRetry], ['unverified', 'runner-undecided', 1, 'unverified', undefined]);
  assert.strictEqual(cause.detail, 'the runner did not decide (runner restart): runner refused the job: runner is restarting (asked again 6 times over 45 min), and the team is set to fallback:hold, so the suite was not run on this host');
});

test('t3032: refusals to the cap with fallback:home run the suite here, once, and it decides; its red is measured again without a second round of retries', async () => {
  const { c, s } = post(['refuse'], { fallback: 'home' });
  await c.run();
  assert.deepStrictEqual([s.asked, s.minutes(), c.homeRuns, c.f.esc().length, holdOf(c.repo), c.f.landed().length], [7, 45, [c.repo.dir], 0, null, 1]);
  const d = undecidedMerge({}, { homes: ['red', 'green'] });
  const t = scripted(d, ['refuse'], { fallback: 'home' });
  await d.run();
  assert.deepStrictEqual([t.asked, t.minutes(), d.homeRuns.length, d.f.landed().length], [8, 45, 2, 1]);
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
    s.onWait = () => { if (holdOf(c.repo).state === 'verifying') steps.push([s.step().replace(/ \([^()]*\)$/, ''), c.f.esc().length]); };
    await bootLoop(c.f);
    await until(() => c.f.landed().length + c.f.esc().length > 0);
    await c.f.m._mergeChain;
    assert.deepStrictEqual(steps[0], ['merged: runner restarting, retry 2 of 6', 0]);
    assert.deepStrictEqual([s.asked, c.f.esc().length, c.f.landed().length, c.homeRuns, c.f.masterHead(), mergeSubjects(c.repo)], [asked, escalated, landed, [], sha, ['Merge t1']]);
    assert.deepStrictEqual(c.f.gated.filter((g) => /again by itself, once/.test(g.body)), []);
  });
}

for (const [lane, step] of [['post', post], ['candidate', candidate]]) {
  test(`t3032: attempts of five minutes each leave room for five retries, all started inside the 60 minutes: ${lane}`, async () => {
    const { c, s } = step(['refuse']);
    const start = s.clock;
    const asks = [];
    s.onAsk = () => { asks.push((s.clock - start) / MIN); s.clock += 5 * MIN; };
    await c.run();
    assert.deepStrictEqual(asks, [0, 6, 13, 22, 35, 55]);
    assert.deepStrictEqual([s.minutes(), c.f.esc().length, c.f.one().mergeRetry], [60, 1, undefined]);
    assert.match(c.f.esc()[0].body, /\(asked again 5 times over 55 min\)/);
  });
}

test('t3032: a wait that a pending restart carries past the 60 minutes ends without asking the runner', async () => {
  const { c, s } = post(['refuse', 'green']);
  const hold = hostHoldFor(c.f);
  s.onWait = () => {
    if (s.waits.length === 1) hold.onWaitEvent({ phase: 'armed', requesters: ['lead'] });
    if (s.minutes() >= 61) delete c.f.deps.hostHold;
  };
  await c.run();
  assert.deepStrictEqual([s.asked, s.minutes(), holdOf(c.repo).cause.code, c.f.esc().length, c.f.one().mergeRetry], [1, 61, 'runner-undecided', 1, undefined]);
  assert.match(holdOf(c.repo).cause.detail, /runner is restarting \(asked again 0 times over 61 min\)/);
});

test('t3032: a wait taken up more than 60 minutes after the first attempt ends without asking the runner', async () => {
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
  assert.match(holdOf(c.repo).cause.detail, /the 60 min for asking the runner again passed during the wait \(asked again 1 time over 12\d min\)/);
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
  await c.f.m._onMergeChain({ team: 'team', ticketId: 't1' }, 'the merge', c.run);
  assert.deepStrictEqual(seen, [1, true, []]);
  assert.deepStrictEqual([s.asked, c.f.esc().length, c.f.landed().length], [2, 0, 1]);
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
    assert.deepStrictEqual([s.asked, s.minutes(), c.candidateRuns().length, c.f.esc().length, c.f.landed().length], [7, 45, homeRuns, escalated, landed]);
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
  s.onWait = () => steps.push([s.step().replace(/ \([^()]*\)$/, ''), c.f.esc().length]);
  await bootLoop(c.f);
  await until(() => c.f.esc().length > 0);
  await c.f.m._mergeChain;
  assert.deepStrictEqual([steps[0], s.asked, c.f.esc().length, c.f.masterHead()], [['accepted: runner restarting, retry 2 of 6', 0], 7, 1, c.before]);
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
