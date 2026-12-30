'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const {
  git, mkRepo, commitOnBranch, untilSpawned, mkLoop, rounds, alive, untilDead, createShadowClient, shadowRemote,
  SHADOW_ON, BOX_DEF, BOX_HASH, boxRemote, GATE_ON, boxLoop, provenanceLoop, GATE_HOLD, undecided, heldNotes, retryAt,
  retryLoop,
} = require('./helpers/ticket-loop-verify-fixture');

function hostHoldOn(f, onRelease = (reason) => f.m._releaseHostHold(reason)) {
  const hold = require('../host-hold').createHostHold({ setTimer: () => null, clearTimer: () => {}, onRelease });
  hold.onWaitEvent({ phase: 'armed', requesters: ['lead'] });
  assert.strictEqual(hold.active(), true, 'ENTER: the host hold is engaged');
  f.deps.hostHold = hold;
  return hold;
}

function heldVerifyLoop() {
  const p = provenanceLoop({ testRunner: GATE_ON, box: true });
  const f = p.b.f;
  const loops = [];
  const loop = f.m._runTicketLoop;
  f.m._runTicketLoop = function (...args) { const r = loop.apply(this, args); loops.push(r); return r; };
  const settle = async () => { for (let i = 0; i < 5; i += 1) { await Promise.all(loops); await new Promise((r) => setImmediate(r)); } };
  const heldLogs = () => f.logs.filter((l) => /^verify for t1 held: a restart is waiting/.test(l.msg)).map((l) => l.msg);
  return { p, f, loops, settle, heldLogs };
}

test('t2596: a gate:on verify under the host hold is deferred, not failed: no box job, no hold stamp, no reviewer, no lead notice, one log line', async () => {
  const h = heldVerifyLoop();
  hostHoldOn(h.f);
  h.p.seed();
  await h.p.loop();
  const t = h.f.one();
  assert.deepStrictEqual([h.p.b.events, t.loopStep, t.verifyHold || null, t.verifyPhase || null, h.f.created.length, h.f.gated.length],
    [[], 'verify', null, null, 0, 0]);
  assert.deepStrictEqual(h.heldLogs(), ['verify for t1 held: a restart is waiting — it starts when the hold ends, or at boot after the relaunch']);
});

test('t2596: the deferred verify starts once when the hold ends without a restart', async () => {
  const h = heldVerifyLoop();
  const hold = hostHoldOn(h.f);
  h.p.seed();
  await h.p.loop();
  assert.deepStrictEqual(h.p.b.events, [], 'ENTER: deferred with no box job');
  hold.onWaitEvent({ phase: 'dropped' });
  await h.settle();
  hold.onWaitEvent({ phase: 'dropped' });
  h.f.m._sweepTickets();
  await h.settle();
  assert.deepStrictEqual([h.p.b.events, h.f.one().loopStep], [['post'], 'review']);
});

test('t2596: after a relaunch the ticket a hold deferred is resumed at boot and verified once', async () => {
  const h = heldVerifyLoop();
  hostHoldOn(h.f, () => {});
  h.p.seed();
  await h.p.loop();
  assert.deepStrictEqual([h.p.b.events, h.f.one().loopStep], [[], 'verify'], 'ENTER: deferred');
  h.f.m._verifyLooped = new Set();
  h.f.m._verifyHostHeld = new Map();
  h.f.deps.hostHold = require('../host-hold').createHostHold({ setTimer: () => null, clearTimer: () => {} });
  h.f.m._resumeOrphanedVerify(h.f.team);
  h.f.m._resumeOrphanedVerify(h.f.team);
  await h.settle();
  assert.deepStrictEqual([h.p.b.events, h.f.one().loopStep], [['post'], 'review']);
});

test('t2596: the post-merge suite of a made merge still runs on the box under the hold', async () => {
  const b = boxLoop(null);
  b.holder.client = boxRemote('green', b.events).client;
  b.f.team.testRunner = GATE_ON;
  b.f.team.dir = mkTmpRoot('clodex-box-team-');
  require('../team-box').writeBox(b.f.team.dir, BOX_DEF);
  hostHoldOn(b.f, () => {});
  const out = await b.f.m._runTicketSuite(b.f.team, b.f.one(), null, { merge: true });
  assert.deepStrictEqual([out.deferred || false, out.decidedBy, out.green, b.events], [false, 'box', true, ['post']]);
});

test('t2596: a gate:shadow comparison under the hold is skipped and recorded as skipped, and the shadow is not submitted', async () => {
  const b = boxLoop(null);
  const remote = shadowRemote('green');
  let submits = 0;
  b.holder.client = { ...remote, shadow: (o) => { submits += 1; return remote.shadow(o); } };
  b.f.m._runnerPeerStatus = (n) => (n === 'runner-1' ? { id: 'p1' } : null);
  hostHoldOn(b.f, () => {});
  const out = await b.f.m._shadowSubmit({ ...b.f.team, testRunner: SHADOW_ON }, { id: 't1' }, '/w', {});
  assert.strictEqual(out, null);
  assert.strictEqual(submits, 0);
  const rows = fsReal.readFileSync(remote.compareFile, 'utf8').trim().split('\n').map((l) => ({ ...JSON.parse(l), at: '<at>' }));
  assert.deepStrictEqual(rows, [{ at: '<at>', team: 'team', kind: 'verify', ticket: 't1', wire: 'push', runner: 'runner-1', skipped: 'host-hold', agree: null, outcomeAgree: null, countsAgree: null, failingAgree: null }]);
});

test('t2596: a due automatic box retry does not fire into the hold and fires once when the hold ends', async () => {
  const r = retryLoop();
  await r.hold();
  assert.strictEqual(r.loops.length, 1, 'ENTER: the first verify ran and was held');
  r.clock.now = 1_060_000;
  const hold = hostHoldOn(r.f);
  assert.strictEqual(await r.sweep(), null);
  assert.strictEqual(r.loops.length, 1);
  assert.deepStrictEqual(r.f.one().boxRetry, retryAt(0, 1_060_000, 1_000_000));
  hold.onWaitEvent({ phase: 'dropped' });
  for (let i = 0; i < 10 && r.loops.length < 2; i += 1) await new Promise((res) => setImmediate(res));
  await r.settle();
  assert.strictEqual(r.loops.length, 2);
});

test('t2596: a seat refused under the hold is told once, from reboot, when the hold is dropped; later sweeps tell it nothing', async () => {
  const h = heldVerifyLoop();
  const { createSuiteHoldNotice, suiteHoldNoticeText } = require('../suite-hold-notice');
  h.f.deps.suiteHoldNotice = createSuiteHoldNotice({ file: pathReal.join(mkTmpRoot('clodex-hold-notice-'), 'suite-hold-notices.json') });
  const hold = hostHoldOn(h.f);
  h.f.deps.suiteHoldNotice.refused('team-hand', 'team');
  h.f.deps.suiteHoldNotice.refused('team-hand', 'team');
  h.f.m._sweepTickets();
  assert.deepStrictEqual(h.f.gated.filter((g) => g.sender === 'reboot'), [], 'nothing is told while the hold is up');
  hold.onWaitEvent({ phase: 'dropped' });
  h.f.m._sweepTickets();
  await h.settle();
  assert.deepStrictEqual(h.f.gated.filter((g) => g.sender === 'reboot'), [{ target: 'team-hand', sender: 'reboot', body: suiteHoldNoticeText('dropped') }]);
});

const GATE_AMD = { ...GATE_ON, arch: 'amd64' };
const ARCH_WHY = 'arch mismatch: asked amd64, runner ran arm64; last output: TOTALS: 5 pass, 0 fail, 5 tests';

for (const [hostArch, held] of [['arm64', true], ['x64', false], ['x86_64', false]]) {
  test(`t2622: a box stamped arm64 under fallback:home with amd64 required and home ${hostArch} ${held ? 'holds once and runs no home suite' : 'runs the home suite once'}`, async () => {
    const p = provenanceLoop({ testRunner: GATE_AMD, box: true, extraDeps: { hostArch } });
    p.b.f.m._pickPool = async () => null;
    p.seed();
    await p.loop();
    const t = p.b.f.one();
    assert.deepStrictEqual(p.b.events.filter((e) => e === 'post' || e === 'spawn'), held ? ['post'] : ['post', 'spawn']);
    if (!held) {
      assert.deepStrictEqual([t.suiteProvenance.verify.decidedBy, t.suiteProvenance.verify.fallbackCode, t.verifyHold], ['home', 'arch-mismatch', undefined]);
      assert.deepStrictEqual(heldNotes(p.b.f), []);
      return;
    }
    assert.strictEqual(p.b.f.created.length, 0, 'no reviewer');
    assert.deepStrictEqual({ ...t.verifyHold, at: typeof t.verifyHold.at }, {
      step: 'verify: box', at: 'number', evidence: `no runner of the required architecture: ${ARCH_WHY}`, recovery: 'box', code: 'arch-mismatch', class: 'deterministic', holdWhy: 'the home machine is arm64, the team requires amd64',
    });
    assert.strictEqual(t.boxRetry, undefined, 'one hold, no retry');
    assert.deepStrictEqual(heldNotes(p.b.f), [
      `[ticket t1 HELD] the box did not decide (no runner of the required architecture): ${ARCH_WHY}. Not run on the home suite (the home machine is arm64, the team requires amd64).\n`
      + 'This will not clear by itself: fix the cause (no runner of the required architecture), then [agent:task verify t1].',
    ]);
    assert.deepStrictEqual(p.b.f.logs.filter((l) => l.level === 'warn' && /box run did not decide/.test(l.msg)).map((l) => l.msg), [
      `ticket t1: verify box run did not decide (no runner of the required architecture) — ${ARCH_WHY}; the ticket is held (the home machine is arm64, the team requires amd64)`,
    ]);
  });
}

test('t2622: a box stamped arm64 with arm64 required decides as on master, with no home run', async () => {
  const p = provenanceLoop({ testRunner: { ...GATE_ON, arch: 'arm64' }, box: true, extraDeps: { hostArch: 'x64' } });
  p.b.f.m._pickPool = async () => null;
  p.seed();
  await p.loop();
  assert.deepStrictEqual(p.b.events, ['post']);
  assert.deepStrictEqual([p.b.f.one().suiteProvenance.verify.decidedBy, p.b.f.one().suiteProvenance.verify.outcome], ['box', 'pass']);
});

test('t2622: _runTicketSuite on home arm64 with amd64 required holds with the home reason in its error, and a post-merge run is held for the same reason', async () => {
  const b = boxLoop(null, { extraDeps: { hostArch: 'arm64' } });
  b.f.m._boxDecide = undecided('arch-mismatch', ARCH_WHY);
  const out = await b.run(GATE_AMD, null);
  assert.deepStrictEqual([out.held, out.decidedBy, out.holdWhy, out.error, b.events], [
    true, null, 'the home machine is arm64, the team requires amd64',
    `no box result (no runner of the required architecture): ${ARCH_WHY}; not run on the home suite (the home machine is arm64, the team requires amd64)`, [],
  ]);
  b.events.length = 0;
  b.f.team.testRunner = GATE_AMD;
  const merged = await b.f.m._runTicketSuite(b.f.team, b.f.one(), null, { merge: true });
  assert.deepStrictEqual([merged.held, merged.heldCode, merged.holdWhy, merged.error, b.events], [true, 'runner-undecided', out.holdWhy, out.error, []]);
});

for (const [reason, testRunner, recovery] of [
  ['the home machine has the wrong architecture', { ...GATE_ON, arch: 'amd64' },
    'No box result decided this verify, and the home machine is arm64, the team requires amd64, so the home suite could not decide. Once the runner can decide, [agent:task verify t1] tries the box again.'],
  ['fallback:hold', { ...GATE_ON, fallback: 'hold' },
    'No box result decided this verify, and fallback:hold kept the home suite from running. Once the runner can decide, [agent:task verify t1] tries the box again.'],
]) {
  test(`t2624: a box hold caused by ${reason} renders its own reason in the recovery text`, async () => {
    const p = provenanceLoop({ testRunner, box: true, extraDeps: { hostArch: 'arm64' } });
    p.b.f.m._boxDecide = undecided('runner-unreachable', 'gone');
    p.seed();
    await p.loop();
    assert.strictEqual(p.b.f.one().verifyHold.recovery, 'box', 'ENTER: the verify is held at verify: box');
    p.b.f.injected.length = 0;
    p.b.f.m._handleTask(p.b.f.seat('lead'), { type: 'task', sub: 'respec', id: 't1', who: null, body: 'x' });
    assert.deepStrictEqual(p.b.f.injected, [
      `[agent:task] error: respec replaces the spec of an OPEN ticket; t1 is done — it is held at "verify: box"; ${recovery}`
      + ' — your task respec body (1 bytes) is saved for the next 30 minutes and then swept: /tmp/spill-stub.txt — copy it out before then',
    ]);
  });
}

test('t2622: a transient hold on home arm64 with amd64 required is retried by the sweep, as under fallback:hold', async () => {
  const r = retryLoop({ testRunner: GATE_AMD, extraDeps: { hostArch: 'arm64' } });
  r.reach.r = { ok: true, info: { box: { state: 'ready', env: { arch: 'x64', box: { definitionHash: BOX_HASH } } }, shares: [] } };
  await r.hold();
  assert.deepStrictEqual(r.f.one().boxRetry, retryAt(0, 1_060_000, 1_000_000), 'ENTER: held and scheduled');
  r.clock.now = 1_060_000;
  assert.strictEqual(await r.sweep(), 't1');
  assert.strictEqual(r.loops.length, 2);
});

const STAGE_BASE = 'b'.repeat(40);
const ONE_FILE = { ok: true, base: STAGE_BASE, files: ['test/a.test.js'], changed: [], bySubject: ['test/a.test.js'], scanners: [], counts: '1 files: 0 changed, 1 by subject, 0 scanners', locked: false };
const NO_FILES = { ok: true, base: STAGE_BASE, files: [], changed: [], bySubject: [], scanners: [], counts: '0 files: 0 changed, 0 by subject, 0 scanners', locked: false };

function stagingLoop({ testRunner = null, sel = ONE_FILE, suite = 'green', extraDeps = {} } = {}) {
  const calls = [];
  const argvs = [];
  const cp = require('node:child_process');
  const p = provenanceLoop({ testRunner, box: !!testRunner, suite, extraDeps: {
    selectOwnTests: (o) => { calls.push(o); return typeof sel === 'function' ? sel(o) : sel; },
    childProcess: { ...cp, spawn: (cmd, args, opts) => { argvs.push([cmd, ...args]); return cp.spawn(cmd, args, opts); } },
    ...extraDeps,
  } });
  git(p.b.repo.dir, ['branch', 'stage-1']);
  p.b.f.team.staging = 'stage-1';
  const f = p.b.f;
  const queued = [];
  f.m._queueAutoMerge = (team, id, landedOn, text) => { queued.push({ id, landedOn, text }); };
  const wt = pathReal.join(p.b.repo.dir, 'wt');
  const seedAs = (staging) => {
    const { staging: _s, ownVerify: _o, verifyPhase: _v, verifyHold: _h, unreviewed: _u, mergeWaiting: _m, ...rest } = f.one();
    f.tstore.save(f.team.root, [{ ...rest, state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand', ...(staging ? { staging } : {}) }]);
  };
  const run = async (staging) => {
    seedAs(staging);
    argvs.length = 0;
    queued.length = 0;
    p.b.events.length = 0;
    await p.loop();
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
  };
  const lines = () => f.broadcasts.map((b) => b.msg && b.msg.body).filter((b) => /^ticket t1 verify: /.test(String(b)));
  const ownVerify = () => { const o = f.one().ownVerify; return o ? { ...o, at: typeof o.at } : o; };
  return { p, f, wt, calls, argvs, queued, run, lines, ownVerify, runner: pathReal.join(wt, 'scripts', 'run-tests.js') };
}

test('t2630: a staging ticket runs its selected files and a trunk ticket in the same fixture runs the bare argv, with no selector call', async () => {
  const s = stagingLoop();
  await s.run('stage-1');
  assert.deepStrictEqual(s.argvs, [[process.execPath, s.runner, '--reporter=dot', 'test/a.test.js']]);
  assert.deepStrictEqual(s.calls, [{ tree: s.wt, roots: ['test', 'cli/test'], base: 'stage-1' }]);
  await s.run(null);
  assert.deepStrictEqual(s.argvs, [[process.execPath, s.runner, '--reporter=dot']]);
  assert.strictEqual(s.calls.length, 1, 'the trunk ticket did not call the selector');
});

test('t2630: the selector gets the team\'s own test roots when team.json sets them', async () => {
  const s = stagingLoop();
  s.f.team.testRoots = ['test', 'web/workshop/test'];
  await s.run('stage-1');
  assert.deepStrictEqual(s.calls, [{ tree: s.wt, roots: ['test', 'web/workshop/test'], base: 'stage-1' }]);
});

test('t2631: one selected file runs, queues the merge with no reviewer and the staging status line, and stamps ownVerify ran', async () => {
  const s = stagingLoop();
  await s.run('stage-1');
  assert.strictEqual(s.argvs.length, 1);
  assert.strictEqual(s.f.created.length, 0, 'no reviewer spawned');
  assert.deepStrictEqual(s.queued.map((q) => [q.id, q.text]), [['t1', 'VERDICT: ACCEPT\n\nMUST-FIX\n(none)\n']]);
  assert.ok(s.lines().includes('ticket t1 verify: own-scope suite green (5/5 passing, 0 failing (exit 0); 1 files: 0 changed, 1 by subject, 0 scanners) — staging ticket, no review; merging into stage-1'), s.lines().join('\n'));
  assert.deepStrictEqual(s.ownVerify(), { base: STAGE_BASE, files: 1, counts: '1 files: 0 changed, 1 by subject, 0 scanners', ran: true, at: 'number' });
});

for (const [name, sel, counts] of [
  ['zero files', NO_FILES, '0 files: 0 changed, 0 by subject, 0 scanners'],
  ['nothing-touched', { ok: false, reason: 'nothing-touched', message: 'own: nothing to compare — branch equals stage-1 and the tree is clean' }, null],
]) {
  test(`t2631: ${name} runs nothing and queues the merge with no reviewer and the no-tests status line`, async () => {
    const s = stagingLoop({ sel });
    await s.run('stage-1');
    assert.deepStrictEqual(s.argvs, []);
    assert.strictEqual(s.f.created.length, 0, 'no reviewer spawned');
    assert.deepStrictEqual(s.queued.map((q) => q.id), ['t1']);
    assert.deepStrictEqual(s.f.esc(), []);
    assert.ok(s.lines().includes('ticket t1 verify: no tests selected for this branch, nothing ran — staging ticket, no review; merging into stage-1'), s.lines().join('\n'));
    assert.deepStrictEqual(s.ownVerify(), { base: sel.ok ? STAGE_BASE : null, files: 0, counts, ran: false, at: 'number' });
  });
}

for (const [staging, opening] of [
  ['stage-1', 'the branch\'s own tests FAIL on your branch — '],
  [null, 'the test suite FAILS on your branch — '],
]) {
  test(`t2631: a red ${staging ? 'own-scope' : 'full'} verify rejects to the hand opening "${opening}" and queues no merge`, async () => {
    const s = stagingLoop({ suite: 'red' });
    await s.run(staging);
    const toHand = s.f.gated.filter((g) => g.target === 'team-hand').map((g) => g.body);
    assert.strictEqual(s.f.one().state, 'open', 'ENTER: the loop rejected the ticket');
    assert.strictEqual(toHand.filter((b) => b.includes(opening)).length, 1, toHand.join('\n---\n'));
    assert.deepStrictEqual([s.queued, s.f.created.length, s.f.one().verdict], [[], 0, undefined]);
  });
}

for (const [reason, message] of [
  ['no-base-ref', 'own: nothing measured — `stage-1` does not resolve in /w'],
  ['no-merge-base', 'own: nothing measured — no merge base between `stage-1` and HEAD'],
]) {
  test(`t2630: a selector ${reason} fails verify: suite naming the staging branch, with no run and no reviewer`, async () => {
    const s = stagingLoop({ sel: { ok: false, reason, message } });
    await s.run('stage-1');
    assert.deepStrictEqual(s.argvs, []);
    assert.strictEqual(s.f.created.length, 0);
    const t = s.f.one();
    assert.deepStrictEqual({ ...t.verifyHold, at: typeof t.verifyHold.at }, {
      step: 'verify: suite', at: 'number', recovery: 'infra',
      evidence: `the own-scope tests of tl-1 could not be selected against the staging branch stage-1: ${message}`,
    });
    assert.deepStrictEqual(s.ownVerify(), { base: null, files: 0, counts: null, ran: false, at: 'number' });
  });
}

test('t2630: under gate:on with a reachable runner a staging ticket runs at home with no box job, and a trunk ticket in the same fixture posts one', async () => {
  const s = stagingLoop({ testRunner: GATE_ON });
  await s.run('stage-1');
  assert.deepStrictEqual([s.p.b.events.filter((e) => e === 'post'), s.argvs.length], [[], 1]);
  await s.run(null);
  assert.deepStrictEqual([s.p.b.events.filter((e) => e === 'post'), s.argvs.length], [['post'], 0]);
});

test('t2630: a host hold still defers a staging verify under gate:on', async () => {
  const s = stagingLoop({ testRunner: GATE_ON });
  hostHoldOn(s.f);
  await s.run('stage-1');
  const t = s.f.one();
  assert.deepStrictEqual([s.argvs, s.p.b.events, t.loopStep, t.verifyHold || null, s.f.created.length], [[], [], 'verify', null, 0]);
  assert.deepStrictEqual(s.f.logs.filter((l) => /^verify for t1 held: a restart is waiting/.test(l.msg)).map((l) => l.msg),
    ['verify for t1 held: a restart is waiting — it starts when the hold ends, or at boot after the relaunch']);
});

for (const [hostArch, held] of [['arm64', true], ['x64', false]]) {
  test(`t2630: a staging verify with amd64 required on a home ${hostArch} ${held ? 'is held with the home-arch reason' : 'runs at home'}`, async () => {
    const s = stagingLoop({ testRunner: { ...GATE_ON, arch: 'amd64' }, extraDeps: { hostArch } });
    await s.run('stage-1');
    assert.deepStrictEqual(s.p.b.events.filter((e) => e === 'post'), []);
    const t = s.f.one();
    if (!held) {
      assert.deepStrictEqual([s.argvs.length, t.verifyHold], [1, undefined]);
      return;
    }
    assert.deepStrictEqual([s.argvs.length, s.f.created.length], [0, 0]);
    assert.deepStrictEqual({ ...t.verifyHold, at: typeof t.verifyHold.at }, {
      step: 'verify: box', at: 'number',
      evidence: 'staging verify runs only at home: a staging verify is never sent to the box; run it here with [agent:task verify t1 home] <reason>, or drop the architecture requirement with [agent:team runner arch:any]',
      recovery: 'box', code: 'arch-mismatch', class: 'deterministic', holdWhy: 'the home machine is arm64, the team requires amd64',
    });
    assert.deepStrictEqual(heldNotes(s.f), [
      '[ticket t1 HELD] the box did not decide (staging verify runs only at home): a staging verify is never sent to the box; run it here with [agent:task verify t1 home] <reason>, or drop the architecture requirement with [agent:team runner arch:any]. Not run on the home suite (the home machine is arm64, the team requires amd64).\n'
      + 'This will not clear by itself: fix the cause (staging verify runs only at home), then [agent:task verify t1].',
    ]);
  });
}

const LOCK_ENV_PROBE = (probe) => 'const fs = require("fs");\n'
  + 'const e = {};\n'
  + 'for (const k of ["CLODEX_TEST_LOCK", "CLODEX_TEST_SLOW_ADVISORY"]) if (k in process.env) e[k] = process.env[k];\n'
  + `fs.writeFileSync(${JSON.stringify(probe)}, JSON.stringify(e));\n`
  + 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\n';

for (const [name, locked, staging, want] of [
  ['a locked staging selection takes the suite lock', true, 'stage-1', { CLODEX_TEST_LOCK: '1' }],
  ['an unlocked staging selection runs with advisory slow timings', false, 'stage-1', { CLODEX_TEST_SLOW_ADVISORY: '1' }],
  ['a trunk ticket gets neither flag', true, null, {}],
]) {
  test(`t2630: ${name}`, async () => {
    const s = stagingLoop({ sel: { ...ONE_FILE, locked } });
    const probe = pathReal.join(s.p.b.repo.dir, 'lock-env.json');
    fsReal.writeFileSync(s.runner, LOCK_ENV_PROBE(probe));
    const saved = { CLODEX_TEST_LOCK: process.env.CLODEX_TEST_LOCK, CLODEX_TEST_SLOW_ADVISORY: process.env.CLODEX_TEST_SLOW_ADVISORY };
    process.env.CLODEX_TEST_LOCK = 'inherited';
    process.env.CLODEX_TEST_SLOW_ADVISORY = 'inherited';
    try {
      if (!staging) { delete process.env.CLODEX_TEST_LOCK; delete process.env.CLODEX_TEST_SLOW_ADVISORY; }
      await s.run(staging);
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    assert.strictEqual(s.argvs.length, 1, 'ENTER: the runner was spawned');
    assert.deepStrictEqual(JSON.parse(fsReal.readFileSync(probe, 'utf8')), want);
  });
}

const { tapAssistant } = require('./lib/assistant-tap');
const escalatedRows = (t) => (t.events || []).filter((e) => e.kind === 'escalated').map(({ at, ...e }) => ({ ...e, at: typeof at }));

test('t2750: a review spawn refusal writes an escalated event and the Assistant queues exactly one ticket-escalated for it', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, noReviewerRole: true });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const tap = tapAssistant(f.tstore, f.team.root, f.team.name);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));
  assert.match((f.esc()[0] || {}).body || '', /stopped at: review: spawn/, 'ENTER: the spawn refusal escalated');
  assert.deepStrictEqual(escalatedRows(f.one()), [{ kind: 'escalated', by: 'ticket-loop', step: 'review: spawn', at: 'number' }]);
  assert.deepStrictEqual(tap.kinds('t1').filter((k) => k === 'ticket-escalated'), ['ticket-escalated']);
  tap.dispose();
});

test('t2750: a throw at the review step writes an escalated event and the Assistant queues exactly one ticket-escalated for it', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  f.m._spawnTicketReview = () => { throw new Error('spawn exploded'); };
  const tap = tapAssistant(f.tstore, f.team.root, f.team.name);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));
  assert.match((f.esc()[0] || {}).body || '', /spawn exploded/, 'ENTER: the throw escalated');
  assert.deepStrictEqual(escalatedRows(f.one()), [{ kind: 'escalated', by: 'ticket-loop', step: 'review', at: 'number' }]);
  assert.deepStrictEqual(tap.kinds('t1').filter((k) => k === 'ticket-escalated'), ['ticket-escalated']);
  tap.dispose();
});

test('t2750: a verify hold that escalates writes verify-hold and escalated, and the Assistant queues one ticket-escalated', async () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const tap = tapAssistant(f.tstore, f.team.root, f.team.name);
  await f.m._runTicketLoop(f.team, 't1');
  const kinds = (f.one().events || []).map((e) => e.kind);
  assert.ok(kinds.includes('verify-hold') && kinds.includes('escalated'), `ENTER: both events were written: ${kinds}`);
  assert.deepStrictEqual(tap.kinds('t1'), ['ticket-escalated']);
  tap.dispose();
});

test('t2750: a box hold reads as held, waiting for a test run, and is not escalated', async () => {
  const p = provenanceLoop({ testRunner: GATE_HOLD, box: true });
  p.b.f.m._runnerPeerStatus = () => null;
  p.seed();
  const tap = tapAssistant(p.b.f.tstore, p.b.f.team.root, p.b.f.team.name);
  await p.loop();
  assert.strictEqual(p.b.f.one().verifyHold.step, 'verify: box', 'ENTER: the ticket is box-held');
  assert.deepStrictEqual(tap.kinds('t1'), ['ticket-held']);
  assert.match(tap.take(Date.now()).text, / t1: held, waiting for a test run\n/);
  tap.dispose();
});

const BIN_GONE = 'spawn claude failed: no pid [cmd=claude resolved=NOT FOUND on PATH cwd=/w proc=darwin/arm64 helper=ok]';
const BIN_THERE = 'spawn claude failed: no pid [cmd=claude resolved=/usr/local/bin/claude cwd=/w proc=darwin/arm64 helper=ok]';
const untilTrue = async (cond, ms = 5000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); };

function flakyCreate(f, failures, message = BIN_GONE) {
  const s = { waits: [], tries: [], failures };
  f.m._spawnRetryWait = async (ms) => { s.waits.push(ms); };
  f.m.create = async (name, ...rest) => {
    s.tries.push(name);
    if (s.tries.length <= s.failures) throw new Error(message);
    f.created.push({ name, systemPrompt: rest[5] });
  };
  return s;
}

async function reviewSpawnLoop(failures, message) {
  const repo = mkRepo();
  const head = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand', rounds: [rounds()[1]].map((x) => ({ ...x, round: 1 })) }]);
  const s = flakyCreate(f, failures, message);
  await f.m._runTicketLoop(f.team, 't1');
  await untilTrue(() => f.created.length > 0 || f.esc().length > 0);
  return Object.assign(s, { f, repo, head });
}

test('t2821: a reviewer spawn that fails twice on a CLI missing from PATH starts on the third try, with no escalation', async () => {
  const r = await reviewSpawnLoop(2);
  assert.deepStrictEqual(r.tries, ['team-reviewer-1-r1', 'team-reviewer-1-r1', 'team-reviewer-1-r1']);
  assert.deepStrictEqual(r.f.created.map((c) => c.name), ['team-reviewer-1-r1']);
  assert.deepStrictEqual(r.waits, [2000, 5000]);
  assert.deepStrictEqual(r.f.esc(), []);
  const t = r.f.one();
  assert.strictEqual(t.loopStep, 'review');
  assert.deepStrictEqual((t.events || []).filter((e) => e.kind === 'escalated'), []);
  assert.deepStrictEqual(r.f.persistence.list().filter((e) => e.reviewTicket).map((e) => e.name), ['team-reviewer-1-r1']);
  assert.deepStrictEqual(r.f.logs.filter((l) => /started on attempt/.test(l.msg)).map((l) => [l.level, l.msg]),
    [['info', 'reviewer team-reviewer-1-r1 for ticket t1 started on attempt 3 after its CLI did not resolve on PATH']]);
});

test('t2821: four reviewer spawns that fail on a CLI missing from PATH escalate as before, naming the four attempts', async () => {
  const r = await reviewSpawnLoop(4);
  assert.strictEqual(r.tries.length, 4);
  assert.deepStrictEqual(r.waits, [2000, 5000, 10000]);
  assert.deepStrictEqual(r.f.created, []);
  const esc = r.f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /stopped at: review: spawn/);
  assert.match(esc[0].body, /resolved=NOT FOUND on PATH .* — 4 attempts made, the CLI did not resolve on PATH on any of them/);
  assert.match(esc[0].body, /\nTo run this step again: \[agent:task retry t1\]$/);
  assert.deepStrictEqual(r.f.persistence.list().filter((e) => e.reviewTicket), []);
});

test('t2821: a reviewer spawn that fails for another cause is not tried again', async () => {
  const r = await reviewSpawnLoop(1, BIN_THERE);
  assert.deepStrictEqual(r.tries, ['team-reviewer-1-r1']);
  assert.deepStrictEqual(r.waits, []);
  const esc = r.f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /resolved=\/usr\/local\/bin\/claude/);
  assert.doesNotMatch(esc[0].body, /attempts made/);
});

async function escalatedAtReviewSpawn() {
  const r = await reviewSpawnLoop(1, 'boom');
  assert.match((r.f.esc()[0] || {}).body || '', /stopped at: review: spawn/, 'ENTER: the reviewer spawn escalated');
  r.f.gated.length = 0;
  r.failures = 0;
  r.tries.length = 0;
  const acks = [];
  r.f.m._taskAck = (s, msg) => { acks.push(msg); };
  const queued = [];
  r.f.m._queueAutoMerge = (team, id, landedOn) => { queued.push({ id, verdict: landedOn.verdict }); };
  const retry = (by = 'lead') => r.f.m._handleTask(r.f.m.sessions.get(by), { type: 'task', sub: 'retry', id: 't1', who: null, body: '' });
  const replies = () => r.f.injected.filter((m) => /^\[agent:task\]/.test(m));
  return { ...r, acks, queued, retry, replies };
}

test('t2821: task retry on a ticket escalated at review: spawn spawns the reviewer on the recorded head, and its ACCEPT merges through the loop', async () => {
  const r = await escalatedAtReviewSpawn();
  const before = r.f.one();
  assert.strictEqual(before.rounds[0].headSha, r.head, 'ENTER: verify recorded the head it diffed');
  r.retry();
  await untilTrue(() => r.f.created.length > 0);
  assert.deepStrictEqual(r.acks, [`[agent:task] ticket t1 spawning its reviewer again on tl-1 at ${r.head.slice(0, 8)} (was escalated at "review: spawn")`]);
  assert.deepStrictEqual(r.f.created.map((c) => c.name), ['team-reviewer-1-r1']);
  assert.match(r.f.created[0].systemPrompt, /review-t1-r1\.diff/);
  const t = r.f.one();
  assert.strictEqual(t.loopStep, 'review');
  assert.deepStrictEqual(t.events.filter((e) => e.kind === 'retry').map(({ at, ...e }) => e), [{ kind: 'retry', by: 'lead', step: 'review: spawn' }]);
  assert.deepStrictEqual(t.rounds.map((x) => x.headSha), [r.head]);
  r.f.seat('team-reviewer-1-r1');
  r.f.m._handleReviewDone(r.f.m.sessions.get('team-reviewer-1-r1'), 'VERDICT: ACCEPT');
  assert.deepStrictEqual(r.queued, [{ id: 't1', verdict: 'ACCEPT' }]);
  assert.strictEqual(r.f.one().verdict, 'ACCEPT');
  assert.strictEqual(r.f.one().mergeWaiting, 'queued');
});

test('t2821: task retry after the branch head moved re-runs verify first, then reviews the new head', async () => {
  const r = await escalatedAtReviewSpawn();
  const moved = commitOnBranch(r.repo.dir, 'tl-1', 'more.txt', 'more\n');
  r.retry();
  assert.deepStrictEqual(r.acks, [`[agent:task] ticket t1: the head of tl-1 moved since the escalation (${r.head.slice(0, 8)} → ${moved.slice(0, 8)}), so verify must run again — re-running from verify, not review`]);
  assert.deepStrictEqual(r.f.one().events.filter((e) => e.kind === 'retry').map(({ at, ...e }) => e), [{ kind: 'retry', by: 'lead', step: 'review: spawn', from: 'verify' }]);
  await untilTrue(() => r.f.created.length > 0);
  assert.deepStrictEqual(r.f.created.map((c) => c.name), ['team-reviewer-1-r1']);
  assert.deepStrictEqual(r.f.one().rounds.map((x) => x.headSha), [moved]);
});

test('t2821: task retry (_taskRetry) re-runs a verify check that could not run', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  const at = Date.now();
  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand',
    verifyHold: { step: 'verify: merge-check', at, evidence: 'git died', recovery: 'infra' },
    events: [{ at, kind: 'done', by: 'team-hand' }, { at, kind: 'escalated', by: 'ticket-loop', step: 'verify: merge-check' }],
  }]);
  const acks = [];
  f.m._taskAck = (s, msg) => { acks.push(msg); };
  f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'retry', id: 't1', who: null, body: '' });
  assert.deepStrictEqual(acks, ['[agent:task] ticket t1 re-verifying from the recorded state (was escalated at "verify: merge-check")']);
  await untilSpawned(f);
  assert.strictEqual(f.one().verifyHold, undefined);
  assert.deepStrictEqual(f.created.map((c) => c.name), ['team-reviewer-1-r1']);
});

const RETRY_REFUSALS = [
  ['a ticket that is not escalated', (r) => { r.save({ events: [] }); },
    /^\[agent:task\] error: ticket t1 is not escalated \(done\) — task retry re-runs only a step the loop escalated; nothing was re-run$/],
  ['a step the verb does not cover', (r) => { r.save({ events: [{ at: 1, kind: 'escalated', by: 'ticket-loop', step: 'merge: conflict' }] }); },
    /^\[agent:task\] error: ticket t1 escalated at "merge: conflict", a step task retry does not re-run — it covers "review: spawn", "review: rework-unchanged", a verify that could not start, a merge whose test did not decide or could not be published, a merge that gave up waiting for the test lock, and a merge refused because the row did not match git or the team settings\. A merge failure is not re-run by this verb: merge the branch yourself and then \[agent:task accept t1\]/],
  ['a merge the loop kept unverified', (r) => { r.save({ events: [{ at: 1, kind: 'escalated', by: 'ticket-loop', step: 'merge: unverified' }] }); },
    /This step is re-run by \[agent:task verify t1\], not by retry; \[agent:task unhold t1\] <reason> ends the hold without a run\.$/],
  ['a branch that is gone', (r) => { r.save({ worktree: { ...r.f.one().worktree, branch: 'tl-gone' } }); },
    /^\[agent:task\] error: ticket t1: its branch tl-gone or its tree .* is gone — there is nothing to run the step on; nothing was re-run$/],
  ['a reviewer already running', (r) => { r.f.seat('team-reviewer-1-r1'); },
    /^\[agent:task\] error: ticket t1 already has a reviewer running \(team-reviewer-1-r1\) — its verdict lands on the ticket; nothing was re-run$/],
  ['a verify already running', (r) => { r.save({ loopStep: 'verify' }); },
    /^\[agent:task\] error: ticket t1 is already verifying — the loop carries it on by itself; nothing was re-run$/],
  ['a seat that is not the lead', (r) => { r.by = 'team-hand'; },
    /^\[agent:task\] error: only the team lead \(lead\) can re-run an escalated ticket's step$/],
];

for (const [name, arrange, want] of RETRY_REFUSALS) {
  test(`t2821: task retry refuses ${name} and re-runs nothing`, async () => {
    const r = await escalatedAtReviewSpawn();
    r.save = (over) => r.f.tstore.save(r.f.team.root, [{ ...r.f.one(), ...over }]);
    r.by = 'lead';
    arrange(r);
    const before = r.f.one();
    r.retry(r.by);
    await new Promise((res) => setImmediate(res));
    const got = r.replies();
    assert.strictEqual(got.length, 1, got.join(' | '));
    assert.match(got[0], want);
    assert.deepStrictEqual(r.acks, []);
    assert.deepStrictEqual(r.f.created, []);
    assert.deepStrictEqual(r.f.one(), before);
  });
}

const STOPPABLE_SUITE = (dir) => {
  const go = pathReal.join(dir, 'stop-go.marker');
  const kidFile = pathReal.join(dir, 'stop-kid.pid');
  const running = pathReal.join(dir, 'stop-running.marker');
  const script = 'const fs = require("fs");\nconst path = require("path");\nconst { spawn } = require("child_process");\n'
    + 'const lock = process.env.CLODEX_TEST_LOCK_DIR;\n'
    + 'fs.mkdirSync(lock, { recursive: true });\nfs.writeFileSync(path.join(lock, "pid"), String(process.pid));\n'
    + `const kid = spawn(process.execPath, ["-e", ${JSON.stringify(`setInterval(() => { if (require("fs").existsSync(${JSON.stringify(go)})) process.exit(0); }, 20);`)}], { stdio: "ignore" });\n`
    + `fs.writeFileSync(${JSON.stringify(kidFile)}, String(kid.pid));\n`
    + `fs.writeFileSync(${JSON.stringify(running)}, "1");\n`
    + `setInterval(() => { if (fs.existsSync(${JSON.stringify(go)})) { fs.rmSync(lock, { recursive: true, force: true }); console.log("TOTALS: 5 pass, 0 fail, 5 tests"); process.exit(0); } }, 20);\n`;
  return {
    script, go, running,
    kid: () => Number(fsReal.readFileSync(kidFile, 'utf8')),
    release: () => fsReal.writeFileSync(go, '1'),
    started: async () => {
      for (let i = 0; i < 400 && !fsReal.existsSync(running); i++) await new Promise((r) => setTimeout(r, 10));
      assert.ok(fsReal.existsSync(running), 'ENTER: the suite child and its grandchild are running');
    },
  };
};

function stoppableLoop(extraDeps = {}) {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, extraDeps });
  const s = STOPPABLE_SUITE(repo.dir);
  fsReal.writeFileSync(pathReal.join(repo.dir, 'wt', 'scripts', 'run-tests.js'), s.script);
  const lockDir = pathReal.join(f.team.root, '.test-digest.lock');
  return { f, s, lockDir };
}

for (const verb of ['reject', 'cancel']) {
  test(`t2887: task ${verb} while the verify suite runs stops its process group, frees the lock and leaves no verdict`, async () => {
    const { f, s, lockDir } = stoppableLoop();
    f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
    const loop = f.m._runTicketLoop(f.team, 't1');
    try {
      await s.started();
      const kid = s.kid();
      assert.ok(alive(kid) && fsReal.existsSync(lockDir), 'ENTER: the grandchild runs and the lock is held');
      const replies = [];
      f.m._taskReject(f.seat('lead'), f.team, { type: 'task', sub: 'reject', id: 't1', who: null, body: 'redo it' }, (m) => replies.push(m));
      if (verb === 'cancel') f.m._taskCancel(f.seat('lead'), f.team, { type: 'task', sub: 'cancel', id: 't1', who: null, body: 'not needed' }, (m) => replies.push(m));
      await untilDead(kid);
      assert.ok(!alive(kid), 'the stop reached the grandchild, so it signalled the whole group');
      s.release();
      await loop;
      await new Promise((r) => setImmediate(r));
      assert.ok(!fsReal.existsSync(lockDir), 'the suite lock is free');
      assert.match(replies[0], /^ticket t1 reopened \(rework\).* — its running verify suite was stopped/);
      if (verb === 'cancel') {
        assert.strictEqual(f.one().state, 'cancelled');
        assert.doesNotMatch(replies[1], /verify suite was stopped/, 'the reject already stopped it, so the cancel names nothing');
      }
      assert.deepStrictEqual(f.created, [], 'no reviewer');
      assert.deepStrictEqual(f.esc(), [], 'no escalation');
      assert.ok(f.broadcasts.some((b) => /verify: suite running/.test(String((b.msg && b.msg.body) || ''))), 'ENTER: the loop notices are captured');
      assert.deepStrictEqual(f.broadcasts.filter((b) => /suite (red|green|failed)|did not finish/.test(String((b.msg && b.msg.body) || ''))), [], 'no suite notice');
    } finally { s.release(); await loop; }
  });
}

test('t2887: a cancel landing after a reject while the suite is still running names the stop in its reply', async () => {
  const { f, s } = stoppableLoop();
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const loop = f.m._runTicketLoop(f.team, 't1');
  try {
    await s.started();
    const kid = s.kid();
    const t = f.one();
    t.state = 'open'; delete t.loopStep;
    f.tstore.save(f.team.root, [t]);
    const replies = [];
    f.m._taskCancel(f.seat('lead'), f.team, { type: 'task', sub: 'cancel', id: 't1', who: null, body: 'not needed' }, (m) => replies.push(m));
    await untilDead(kid);
    assert.ok(!alive(kid), 'the cancel stopped the group');
    assert.match(replies[0], /^ticket t1 cancelled — its running verify suite was stopped/);
    await loop;
    assert.deepStrictEqual([f.created, f.esc()], [[], []]);
  } finally { s.release(); await loop; }
});

test('t2887: a stopped verify cancels its shadow job on the runner and writes no comparison row', async () => {
  const asks = [];
  let cancelled = false;
  const conn = {
    suiteAsk: (method, p) => {
      asks.push(`${method} ${p}`);
      if (p === '/api/suite/info') return Promise.resolve({ status: 200, body: { ok: true, limits: {}, env: { envKey: 'k' } } });
      if (method === 'POST') return Promise.resolve({ status: 200, body: { ok: true, state: 'queued' } });
      if (method === 'DELETE') { cancelled = true; return Promise.resolve({ status: 200, body: { ok: true } }); }
      if (p.includes('/output?')) return Promise.resolve({ status: 200, body: { ok: true, text: '', offset: 0, total: 0 } });
      const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
      return new Promise((r) => setImmediate(r)).then(() => ({ status: 200, body: { ok: true, jobs: [cancelled
        ? { id, state: 'done', treeHash: 'a'.repeat(40), exit: null, reason: 'cancelled', queueMs: 0, setupMs: 0, runMs: 0, out: {} }
        : { id, state: 'running', treeHash: 'a'.repeat(40) }] } }));
    },
  };
  const compareFile = pathReal.join(mkTmpRoot('clodex-shadow-'), 'suite-compare.jsonl');
  const client = createShadowClient({
    getPeerManager: () => ({ get: () => conn }),
    getSuiteDesk: () => null,
    compareFile,
    snapshot: { snapshotTree: async () => ({ treeHash: 'a'.repeat(40), head: 'b'.repeat(40), headTree: 'a'.repeat(40) }), releaseSnapshot: () => {} },
    sleep: () => new Promise((r) => setImmediate(r)),
  });
  const { f, s } = stoppableLoop({ getSuiteClient: () => client });
  f.m._runnerPeerStatus = (n) => (n === 'runner-1' ? { id: 'p1' } : null);
  const team = { ...f.team, testRunner: SHADOW_ON };
  const run = f.m._runTicketSuite(team, f.one());
  let out = null;
  try {
    await s.started();
    assert.ok(asks.some((a) => a === 'POST /api/suite/jobs'), 'ENTER: the shadow job was submitted');
    assert.strictEqual(f.m._stopVerifySuite(f.team, 't1', 'rejected'), true, 'ENTER: a verify run was registered and stopped');
    out = await run;
  } finally { s.release(); await run; }
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual([out.cancelled, out.ran, out.decidedBy], ['rejected', false, null]);
  assert.ok(asks.some((a) => a.startsWith('DELETE /api/suite/jobs/')), 'the shadow job was cancelled on the runner');
  assert.ok(!fsReal.existsSync(compareFile), 'a cancelled pair is not a disagreement: no compare row');
});

test('t2887: cancel during the post-merge suite leaves it running', async () => {
  const { f, s, lockDir } = stoppableLoop();
  const run = f.m._runTicketSuite(f.team, f.one(), null, { merge: true });
  try {
    await s.started();
    const kid = s.kid();
    assert.strictEqual(f.m._stopVerifySuite(f.team, 't1', 'cancelled'), false);
    const replies = [];
    f.m._taskCancel(f.seat('lead'), f.team, { type: 'task', sub: 'cancel', id: 't1', who: null, body: 'not needed' }, (m) => replies.push(m));
    assert.doesNotMatch(replies[0], /verify suite was stopped/);
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(alive(kid) && fsReal.existsSync(lockDir), 'the post-merge run and its lock survive the cancel');
  } finally { s.release(); }
  const out = await run;
  assert.deepStrictEqual([out.ran, out.green, out.cancelled], [true, true, undefined]);
});

test('t2887: reject and cancel of a ticket whose verify has ended are unchanged', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(f.created.length, 1, 'ENTER: the verify ran to a reviewer');
  assert.strictEqual(f.m._suiteStops.size, 0, 'the run deregistered itself');
  const replies = [];
  f.m._taskReject(f.seat('lead'), f.team, { type: 'task', sub: 'reject', id: 't1', who: null, body: 'redo it' }, (m) => replies.push(m));
  f.m._taskCancel(f.seat('lead'), f.team, { type: 'task', sub: 'cancel', id: 't1', who: null, body: 'not needed' }, (m) => replies.push(m));
  assert.match(replies[0], /^ticket t1 reopened \(rework\)/);
  assert.match(replies[1], /^ticket t1 cancelled/);
  for (const r of replies) assert.doesNotMatch(r, /verify suite was stopped/);
});

test('t2887: a stop landing before the spawn spawns no runner', async () => {
  const { f, s } = stoppableLoop();
  s.release();
  let stopped = null;
  f.m._shadowSubmit = async () => { stopped = f.m._stopVerifySuite(f.team, 't1', 'rejected'); return null; };
  const out = await f.m._runTicketSuite(f.team, f.one());
  assert.strictEqual(stopped, true, 'ENTER: the stop landed while the run was registered, before its spawn');
  assert.deepStrictEqual([out.cancelled, out.runnerPid, out.ran], ['rejected', null, false]);
  assert.strictEqual(f.m._suiteStops.size, 0);
});
