'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');

const { mkTmpRoot } = require('./lib/tmp-roots');
const { aheadTests } = require('./lib/run-ahead');
const {
  git, mkRepo, mkMerge, ACCEPT, LANDED, holdFile, holdOf, bootLoop, addMergeTicket, earlierResult,
  boxMergeClient, hostHoldFor, landingFixture, mergeShaOf, plantRunner, mergeSubjects, trunkBranch,
  heldFixture, deadHoldBoot, leadVerb, history, holdNotes, twoTeams, MIN, ledgerRun, undecidedMerge,
  armRestart, relaunch, manyNames,
} = require('./lib/ticket-auto-merge-fixture');

const ahead = aheadTests(4);
const SILENT = 'the runner did not decide (outcome unknown): cancelled on runner, and ';
const RESTART_SAYS = 'a restart was waiting on this host, so the suite was not run here; a verify is refused until that restart is over';
for (const [name, args, prepare, code, says, logged] of [
  ['the team is set to fallback:hold', [{ fallback: 'hold' }], null, 'runner-undecided',
    () => `${SILENT}the team is set to fallback:hold, so the suite was not run on this host`, () => 'fallback:hold'],
  ['a restart was asked for while the runner worked', [{}, { during: armRestart }], null, 'restart',
    () => `${SILENT}${RESTART_SAYS}`, () => 'a restart is waiting on this host'],
  ['the runner client withdrew for a restart', [{}, { result: { unknown: 'withdrawn', hostHeld: true, res: null, record: null } }], null, 'restart', () => RESTART_SAYS, null],
  ['this host has the wrong architecture', [{ arch: 'amd64' }, { extraDeps: { hostArch: 'arm64' } }], null, 'runner-undecided',
    () => `${SILENT}this host cannot decide (the home machine is arm64, the team requires amd64)`, () => 'the home machine is arm64, the team requires amd64'],
  ['the last full run here was killed at its limit', [{}], (f, repo) => ledgerRun(f, repo.dir), 'runner-undecided',
    (repo, at) => `${SILENT}the last full run on this host in ${repo.dir} was killed after 41 min at ${at}, so it was not started here again`,
    (repo, at) => `the last full run on this host in ${repo.dir} was killed after 41 min at ${at}`],
]) {
  test(`t2951: _homeStop — an undecided post-merge run does not fall back home when ${name}: the merge stays, unverified, and the escalation says why`, ahead(async () => {
    const c = undecidedMerge(...args);
    const { repo, f, before } = c;
    const at = prepare ? prepare(f, repo) : null;
    await c.run();
    const sha = f.masterHead();
    assert.deepStrictEqual([c.asked(), c.homeRuns], [1, []], 'the runner was asked once and nothing ran here');
    assert.deepStrictEqual([mergeShaOf(repo), git(repo.dir, ['rev-parse', `${sha}^1`])], [sha, before], 'master is at the merge');
    const record = holdOf(repo);
    assert.deepStrictEqual([record.state, record.cause.code, record.cause.detail], ['unverified', code, says(repo, at)]);
    assert.deepStrictEqual(record.runs.map((r) => [r.trigger, r.route, r.outcome, r.code]), [['merge', 'none', 'undecided', code]]);
    assert.deepStrictEqual([f.one().mergeError, f.one().mergeHold.cause, 'mergeWaitingHome' in f.one()], ['unverified', code, false]);
    assert.deepStrictEqual(f.gated.filter((g) => /now runs on this host/.test(g.body)), [], 'no home run was announced');
    assert.strictEqual(f.esc().length, 1);
    const [{ body }] = f.esc();
    assert.ok(body.includes(`did not decide: ${says(repo, at)}. Route: runner (`), body);
    assert.ok(body.includes(`got no result from the runner and ran nothing on this host (merge): undecided, ${code}. Nothing was reverted`), body);
    assert.ok(body.includes('[agent:task verify t1] runs the suite again') && body.includes('[agent:task unhold t1] <reason> ends the hold'), body);
    assert.doesNotMatch(body, /preserved/, 'no output file is named for a run that never started');
    if (logged) {
      assert.deepStrictEqual(f.logs.filter((l) => /box run did not decide/.test(l.msg)).map((l) => l.msg),
        [`ticket t1: post-merge box run did not decide (outcome unknown) — cancelled on runner; the merge stays unverified (${logged(repo, at)})`]);
    }
  }));
}

test('t2951: an undecided post-merge run with none of those reasons still runs the home suite, which decides', ahead(async () => {
  const c = undecidedMerge();
  hostHoldFor(c.f);
  ledgerRun(c.f, c.repo.dir, { id: 'old' });
  ledgerRun(c.f, c.repo.dir, { id: 'since', outcome: 'fail', endedAgo: 5 * MIN, ran: 9 * MIN });
  await c.run();
  assert.deepStrictEqual([c.asked(), c.homeRuns, holdOf(c.repo), c.f.esc().length, c.f.landed().length], [1, [c.repo.dir], null, 0, 1]);
  assert.match(c.f.landed()[0].body, /5\/5 passing, 0 failing \(exit 0\) \(home, box unavailable: outcome unknown\)/);
}));

for (const [name, runs, known] of [
  ['no run on record', [], false],
  ['a full run killed at the limit', [{}], true],
  ['one killed after exactly the guaranteed 21 minutes', [{ ran: 21 * MIN }], true],
  ['one killed after less than that, most of its limit spent waiting for the lock', [{ ran: 21 * MIN - 1000 }], false],
  ['one killed six hours ago', [{ endedAgo: 360 * MIN }], false],
  ['one killed just under six hours ago', [{ endedAgo: 359 * MIN }], true],
  ['one killed with no start row', [{ noStart: true }], false],
  ['one killed in another tree', [{ start: { tree: '/elsewhere' } }], false],
  ['a partial run killed', [{ start: { scope: 'own' } }], false],
  ['one killed on a runner', [{ start: { where: 'runner-1' } }], false],
  ['a kill and then a pass', [{}, { id: 'run-2', outcome: 'pass', endedAgo: 5 * MIN }], false],
  ['a kill and then a run that was stopped', [{}, { id: 'run-2', outcome: 'killed', endedAgo: 5 * MIN }], true],
  ['a pass and then a kill', [{ outcome: 'pass' }, { id: 'run-2', endedAgo: 5 * MIN }], true],
]) {
  test(`t2951: _homeShownUnable — ${name} ${known ? 'shows' : 'does not show'} that this host cannot finish the suite`, () => {
    const { repo, f } = landingFixture('green');
    for (const r of runs) ledgerRun(f, repo.dir, r);
    assert.strictEqual(/^the last full run on this host in /.test(f.m._homeShownUnable(repo.dir) || ''), known);
  });
}

test('t2951: _homeShownUnable reads a kill that only the rotated ledger still holds, through a symlinked tree', () => {
  const { repo, f } = landingFixture('green');
  ledgerRun(f, fsReal.realpathSync(repo.dir));
  fsReal.renameSync(f.m._suiteLedgerFile(), `${f.m._suiteLedgerFile()}.1`);
  const link = pathReal.join(mkTmpRoot('clodex-ledger-link-'), 'tree');
  fsReal.symlinkSync(repo.dir, link);
  assert.match(f.m._homeShownUnable(link), /was killed after 41 min at /);
});

test('t2951: a hold kept because the runner did not decide is re-verified by task verify under the same rule, and task verify home runs here all the same', ahead(async () => {
  const c = undecidedMerge({ fallback: 'hold' });
  await c.run();
  assert.deepStrictEqual([holdOf(c.repo).state, c.homeRuns], ['unverified', []], 'ENTER: held with no home run');
  await leadVerb(c.f, 'verify');
  assert.deepStrictEqual([c.asked(), c.homeRuns, holdOf(c.repo).runs.map((r) => [r.trigger, r.route, r.code])],
    [2, [], [['merge', 'none', 'runner-undecided'], ['verify', 'none', 'runner-undecided']]]);
  await leadVerb(c.f, 'verify', { home: true, body: 'the runner is down' });
  assert.deepStrictEqual([c.asked(), c.homeRuns, holdOf(c.repo), c.f.landed().length], [2, [c.repo.dir], null, 1]);
}));

for (const [name, homes, code, second, shown] of [
  ['fails with other names', ['red', 'redother'], 'red-then-other', 'red',
    () => 'and the second run of the same commit failed with no failing test in common (4/5 passing, 1 failing (exit 1), FAILING: something else), so the failure is not confirmed'],
  ['prints no TOTALS', ['red', 'silent'], 'red-then-undecided', 'undecided', () => 'and the second run did not decide: the run ended without a usable result ('],
]) {
  test(`t2965: a merge red on this host after an undecided runner is kept when the second run ${name}`, ahead(async () => {
    const { repo, f, before, run, homeRuns, asked } = undecidedMerge({}, { homes });
    await run();
    const sha = f.masterHead();
    assert.deepStrictEqual([asked(), homeRuns], [2, [repo.dir, repo.dir]], 'ENTER: both runs asked the runner and ran here');
    assert.deepStrictEqual([mergeShaOf(repo), git(repo.dir, ['rev-parse', `${sha}^1`])], [sha, before], 'master is at the merge');
    const record = holdOf(repo);
    assert.deepStrictEqual([record.state, record.cause.code], ['unverified', code]);
    assert.deepStrictEqual(record.runs.map((r) => [r.trigger, r.route, r.outcome, r.code, r.tested]), [['merge', 'home', 'red', 'red', sha], ['remeasure', 'home', second, code, sha]]);
    const [{ body }] = f.esc();
    assert.deepStrictEqual([f.esc().length, f.landed().length], [1, 0]);
    assert.ok(body.includes('did not decide: it FAILED on this host (3/5 passing, 2 failing (exit 1), FAILING: the merge broke this; and this one too'), body);
    assert.ok(body.includes(shown()), body);
    assert.ok(body.includes(`ran the suite (merge, home): red, red; ran the suite (remeasure, home): ${second}, ${code}. Nothing was reverted`), body);
    assert.ok(body.includes('[agent:task verify t1] runs the suite again') && body.includes('[agent:task unhold t1] <reason> ends the hold'), body);
    const notes = f.gated.filter((g) => /now runs on this host/.test(g.body)).map((g) => g.body);
    assert.strictEqual(notes.length, 2);
    assert.ok(notes[1].includes('This is the second run of a merge that failed on this host: a failure that shares a failing test with the first run reverts the merge, unless the branch already failed it before; a pass ends the hold as on any green; anything else, a kill at the 111 min limit included, keeps the merge'), notes[1]);
  }));
}

test('t2965: two reds on this host with one failing test in common revert the merge, and the notice names both runs and the common test', ahead(async () => {
  const { repo, f, before, run, homeRuns } = undecidedMerge({}, { homes: ['red', 'redpart'] });
  await run();
  assert.strictEqual(homeRuns.length, 2);
  assert.deepStrictEqual([git(repo.dir, ['rev-parse', 'master^{tree}']), holdOf(repo), f.one().mergeError], [git(repo.dir, ['rev-parse', `${before}^{tree}`]), null, 'suite']);
  const [{ body }] = f.esc();
  assert.match(body, /stopped at: merge: suite\n/);
  assert.match(body, /FAILING: and this one too; something else\nMeasured twice: the first run on this host also failed \(3\/5 passing, 2 failing \(exit 1\), FAILING: the merge broke this; and this one too; output at (\S+)\)\. Failing in both runs: and this one too\n/);
  const first = /; output at (\S+?)\)\. Failing/.exec(body)[1];
  const last = /preserved at (\S+)/.exec(body)[1];
  assert.match(fsReal.readFileSync(first, 'utf8'), /the merge broke this/);
  assert.match(fsReal.readFileSync(last, 'utf8'), /something else/);
}));

test('t2965: a runner red reverts at once, and so does a home red of a team with no runner and of a home verify', ahead(async () => {
  const boxRed = boxMergeClient('red', []).client;
  const box = undecidedMerge({}, { homes: ['red', 'red'] });
  box.f.deps.getSuiteClient = () => boxRed;
  await earlierResult(box.repo, []);
  await box.run();
  assert.deepStrictEqual([box.homeRuns, box.f.one().mergeError, holdOf(box.repo)], [[], 'suite', null]);
  assert.match(box.f.esc()[0].body, /FAILING: box only\n/);
  const home = undecidedMerge({ gate: 'off' }, { homes: ['red', 'red'] });
  await home.run();
  assert.deepStrictEqual([home.asked(), home.homeRuns.length, home.f.one().mergeError, holdOf(home.repo)], [0, 1, 'suite', null]);
  const asked = undecidedMerge({ fallback: 'hold' }, { homes: ['red', 'red'] });
  await asked.run();
  assert.deepStrictEqual(asked.homeRuns, [], 'ENTER: held with no home run');
  await leadVerb(asked.f, 'verify', { home: true, body: 'the runner is down' });
  assert.deepStrictEqual([asked.homeRuns.length, asked.f.one().mergeError, holdOf(asked.repo)], [1, 'suite', null]);
}));

test('t2965: _remeasureLanded, heldFor — a second run that _homeStop refuses starts nothing here and keeps the merge', ahead(async () => {
  const c = undecidedMerge({}, { homes: ['red', 'red'], during: (f, n) => { if (n === 2) armRestart(f); } });
  await c.run();
  const record = holdOf(c.repo);
  assert.deepStrictEqual([c.asked(), c.homeRuns.length, record.state, record.cause.code, mergeShaOf(c.repo)], [2, 1, 'unverified', 'red-then-undecided', c.f.masterHead()]);
  assert.deepStrictEqual(record.runs.map((r) => [r.trigger, r.route, r.outcome, r.tested]), [['merge', 'home', 'red', c.f.masterHead()], ['remeasure', 'none', 'undecided', null]]);
  assert.ok(record.cause.detail.endsWith(`and the second run did not decide: ${SILENT}${RESTART_SAYS}; one failure on this host does not revert a merge`), record.cause.detail);
}));

test('t2965: a commit that lands between the two runs stops the revert, though both fail the same tests', ahead(async () => {
  const c = undecidedMerge({}, { homes: ['red', 'red'] });
  let merge = null;
  const real = c.f.m._remeasureLanded;
  c.f.m._remeasureLanded = function (...a) { merge = c.f.masterHead(); git(c.repo.dir, ['commit', '-q', '--allow-empty', '-m', 'on top']); return real.apply(this, a); };
  await c.run();
  const top = c.f.masterHead();
  assert.deepStrictEqual([c.homeRuns.length, git(c.repo.dir, ['log', '-1', '--format=%s']), mergeShaOf(c.repo)], [2, 'on top', merge], 'ENTER: both ran, and the commit is the tip');
  const { state, cause } = holdOf(c.repo);
  assert.deepStrictEqual([state, cause.code, cause.headWas, cause.headIs], ['unverified', 'red-then-undecided', top, top]);
  assert.ok(cause.detail.includes(`the second run did not decide: HEAD of ${c.repo.dir} was ${top.slice(0, 12)} when the run started`), cause.detail);
}));

test('t2965: heldFor — a run refused here after HEAD moved says nothing ran, not that a result was discarded', ahead(async () => {
  const c = undecidedMerge({ fallback: 'hold' }, { during: () => git(c.repo.dir, ['commit', '-q', '--allow-empty', '-m', 'on top']) });
  await c.run();
  const { cause } = holdOf(c.repo);
  assert.deepStrictEqual([cause.code, cause.detail], ['head-moved', 'the runner did not decide (outcome unknown): cancelled on runner, the team is set to fallback:hold, nothing was run on this host, '
    + `and HEAD of ${c.repo.dir} is now ${c.f.masterHead().slice(0, 12)} (expected ${mergeShaOf(c.repo).slice(0, 12)})`]);
  const d = undecidedMerge({ fallback: 'hold' }, { during: () => fsReal.writeFileSync(pathReal.join(d.repo.dir, 'stray.txt'), 'x') });
  await d.run();
  assert.match(holdOf(d.repo).cause.detail, /, nothing was run on this host, and \S+ has uncommitted changes$/);
}));

test('t2965: the second run gets a full deadline of its own in the record', ahead(async () => {
  const c = undecidedMerge({}, { homes: ['red', 'green'], during: (f, n) => {
    const file = holdFile(c.repo);
    const record = holdOf(c.repo);
    if (n === 1) fsReal.writeFileSync(file, JSON.stringify({ ...record, owner: { ...record.owner, deadline: 1 } }));
    else seen.push(record.owner.deadline > Date.now() + 111 * MIN);
  } });
  const seen = [];
  await c.run();
  assert.deepStrictEqual(seen, [true]);
}));

test('t2965: _reverifyAtBoot — a hold left by a waiting restart is verified once after the relaunch, merges nothing again, and a green ends it', ahead(async () => {
  const c = undecidedMerge({}, { homes: ['green'], during: (f, n) => { if (n === 1) armRestart(f); }, bootTeams: true });
  await c.run();
  const sha = c.f.masterHead();
  assert.deepStrictEqual([holdOf(c.repo).cause.code, c.homeRuns], ['restart', []], 'ENTER: held by the restart with no home run');
  assert.ok(c.f.esc()[0].body.includes('RECOVERY: The next start of the app runs the suite again by itself.'), c.f.esc()[0].body);
  await relaunch(c.f);
  assert.deepStrictEqual([c.asked(), c.homeRuns.length, holdOf(c.repo), c.f.landed().length, c.f.masterHead(), mergeSubjects(c.repo)], [2, 1, null, 1, sha, ['Merge t1']]);
  await relaunch(c.f);
  assert.deepStrictEqual([c.asked(), c.f.esc().length, c.f.landed().length], [2, 1, 1], 'the next start runs nothing and says nothing');
}));

test('t2965: a run cut short by a crash is verified once at boot; one more cut is told and not run again', ahead(async () => {
  const { repo, f, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging' }, auto: true });
  await plant();
  const sha = f.masterHead();
  const real = f.m._verifyLandedMerge;
  const runs = [];
  f.m._verifyLandedMerge = async (ctx) => { runs.push([ctx.trigger, ctx.by, ctx.expect, holdOf(repo).auto]); };
  await relaunch(f);
  assert.deepStrictEqual(runs, [['boot', 'ticket-loop', sha, { crash: 1 }]]);
  assert.strictEqual(f.esc().length, 1);
  assert.ok(f.esc()[0].body.includes('RECOVERY: The loop now runs the suite on master again by itself, once, and reports the result; '), f.esc()[0].body);
  const cut = holdOf(repo);
  assert.strictEqual(cut.state, 'verifying', 'ENTER: the boot run had started');
  fsReal.writeFileSync(holdFile(repo), JSON.stringify({ ...cut, owner: { ...cut.owner, instance: 'stopped' } }));
  f.m._verifyLandedMerge = real;
  await relaunch(f);
  assert.deepStrictEqual([runs.length, holdOf(repo).state, holdOf(repo).cause.code, f.esc().length], [1, 'unverified', 'crash', 2]);
  assert.ok(f.esc()[1].body.includes('(boot, by ticket-loop), so there is none') && !f.esc()[1].body.includes('again by itself'), f.esc()[1].body);
  const record = holdOf(repo);
  await relaunch(f);
  assert.deepStrictEqual([holdOf(repo), f.gated.length, f.masterHead()], [record, 2, sha]);
}));

test('t2965: a crash hold whose boot run passes closes the ticket', ahead(async () => {
  const { repo, f, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging' }, auto: true });
  await plant();
  await relaunch(f);
  assert.deepStrictEqual([holdOf(repo), f.landed().length, mergeSubjects(repo)], [null, 1, ['Merge t1']]);
}));

test('t2965: at boot one home red never reverts, even for a team with no runner; a green second run closes the ticket, two reds with a common test revert', ahead(async () => {
  for (const [homes, subject, error] of [[['red', 'green'], 'Merge t1: the work', undefined], [['red', 'red'], 'Revert "Merge t1: the work"', 'suite']]) {
    const { repo, f, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging' }, auto: true });
    await plant();
    const real = f.m._runTicketSuite;
    const left = [...homes];
    f.m._runTicketSuite = function (...a) { if (left.length) plantRunner(repo, left.shift()); return real.apply(this, a); };
    await relaunch(f);
    assert.deepStrictEqual([left, git(repo.dir, ['log', '-1', '--format=%s', 'master']), f.one().mergeError], [[], subject, error]);
  }
}));

test('t2965: at boot a restart asked for during the first home red stops the second run of a team with no runner', ahead(async () => {
  const { repo, f, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging' }, auto: true });
  await plant();
  plantRunner(repo, 'red');
  const real = f.m._runTicketSuite;
  let runs = 0;
  f.m._runTicketSuite = async function (...a) { runs += 1; const s = await real.apply(this, a); armRestart(f); return s; };
  await relaunch(f);
  assert.deepStrictEqual([runs, holdOf(repo).cause.code, holdOf(repo).runs.map((r) => [r.trigger, r.route])], [1, 'red-then-undecided', [['boot', 'home'], ['remeasure', 'none']]]);
  const { body } = f.esc()[1];
  assert.ok(body.includes('Route: none, a restart was waiting on this host. ') && body.includes('; ran nothing on this host (remeasure): undecided, red-then-undecided. '), body);
  assert.ok(!/runner/.test(body.split('RECOVERY')[0]), body);
}));

test('t2965: a boot run that cannot start is told once with its reason, is tried again at the next boot, and says nothing twice', ahead(async () => {
  const { repo, f, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging' }, auto: true });
  await plant();
  const stray = pathReal.join(repo.dir, 'stray.txt');
  fsReal.writeFileSync(stray, 'x');
  await relaunch(f);
  assert.deepStrictEqual([holdOf(repo).state, holdOf(repo).auto, holdNotes(f).length], ['unverified', { crash: 0 }, 1]);
  assert.match(holdNotes(f)[0].body, /^\[ticket t1 MERGE HOLD\] the loop could not run the suite on master again by itself: error: \S+ has uncommitted changes, .*; nothing was started\. \[agent:task verify t1\] runs the suite/);
  const told = f.gated.length;
  await relaunch(f);
  assert.deepStrictEqual([f.gated.length, holdOf(repo).state], [told, 'unverified']);
  fsReal.unlinkSync(stray);
  await relaunch(f);
  assert.deepStrictEqual([holdOf(repo), f.landed().length], [null, 1]);
}));

for (const [what, homes, shared] of [
  ['a passing test over the time bar', ['slowA', 'slowB'], 'S is slow'],
  ['a stale entry of the slow-test list', ['staleA', 'staleB'], 'stale allowlist entry X'],
  ['a parent test whose subtest failed', ['parentA', 'parentB'], 'P'],
]) {
  test(`t2965: two reds on this host that share only ${what} have no failing test in common, and the merge stays`, ahead(async () => {
    const { repo, f, run, homeRuns } = undecidedMerge({}, { homes });
    const suites = [];
    const real = f.m._runTicketSuite;
    f.m._runTicketSuite = async function (...a) { const s = await real.apply(this, a); suites.push(s); return s; };
    await run();
    assert.deepStrictEqual([homeRuns.length, suites.map((s) => s.failing)], [2, [`A fails; ${shared}`, `B fails; ${shared}`]], 'ENTER: both runs listed the shared name');
    assert.deepStrictEqual(suites.map((s) => s.failingNames), [['A fails'], ['B fails']]);
    const { state, cause } = holdOf(repo);
    assert.deepStrictEqual([state, cause.code, mergeShaOf(repo)], ['unverified', 'red-then-other', f.masterHead()]);
    assert.ok(cause.detail.includes('FAILING: A fails; output at ') && cause.detail.includes('FAILING: B fails), so the failure is not confirmed'), cause.detail);
  }));
}

test('t2965: a test that is over the time bar and also fails in both runs is common, and the merge is reverted', ahead(async () => {
  const { repo, f, before, run, homeRuns } = undecidedMerge({}, { homes: ['slowRedA', 'slowRedB'] });
  await run();
  assert.deepStrictEqual([homeRuns.length, git(repo.dir, ['rev-parse', 'master^{tree}']), holdOf(repo)], [2, git(repo.dir, ['rev-parse', `${before}^{tree}`]), null]);
  assert.match(f.esc()[0].body, /Failing in both runs: S is slow\n/);
}));

test('t2965: the suite-at-home mark of the first run is gone while the runner is asked for the second', ahead(async () => {
  const marks = [];
  const c = undecidedMerge({}, { homes: ['red', 'green'], during: (f) => marks.push(['mergeWaitingHome' in f.one(), f.one().mergeWaiting]) });
  const real = c.f.m._remeasureLanded;
  c.f.m._remeasureLanded = function (...a) { marks.push(['mergeWaitingHome' in c.f.one(), c.f.one().mergeWaiting]); return real.apply(this, a); };
  await c.run();
  assert.deepStrictEqual(marks, [[false, 'merging'], [true, 'merging'], [false, 'merging']]);
}));

test('t2965: _awaitBootRunner — the boot run waits for the runner to come back, and starts without it after five minutes', ahead(async () => {
  for (const back of [true, false]) {
    const c = undecidedMerge({ fallback: 'hold' }, { during: (f, n) => { if (n === 1) armRestart(f); }, bootTeams: true });
    await c.run();
    assert.strictEqual(holdOf(c.repo).cause.code, 'restart', 'ENTER: held by the restart');
    let now = 1_000_000;
    let polls = 0;
    let live = false;
    c.f.m._mergeRetryNow = () => now;
    c.f.m._runnerPeerStatus = () => ({ id: 'p1', online: live, caps: ['suite'] });
    c.f.m._scheduleMergeRetry = (fn, ms) => {
      assert.strictEqual(c.asked(), 1, 'nothing is asked of a runner that is away');
      polls += 1; now += ms; live = back && polls === 3;
      setImmediate(fn);
      return null;
    };
    delete c.f.deps.hostHold;
    let ended = null;
    const done = new Promise((res) => { ended = res; });
    const real = c.f.m._reverifyAtBoot;
    c.f.m._reverifyAtBoot = async function (...a) { try { await real.apply(this, a); } finally { ended(); } };
    await bootLoop(c.f);
    await done;
    assert.deepStrictEqual([polls, c.asked()], [back ? 3 : 150, 2]);
  }
}));

test('t2965: node\'s dot reporter lists a parent test beside its failed subtest, in the shape the parentA stub prints', () => {
  const dir = mkTmpRoot('clodex-subtest-');
  const file = pathReal.join(dir, 'p.test.js');
  fsReal.writeFileSync(file, "require('node:test')('P', async (t) => { await t.test('A fails', () => { throw new Error('x'); }); });\n");
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const { stdout } = require('node:child_process').spawnSync(process.execPath, ['--test', '--test-reporter=dot', file], { encoding: 'utf8', env });
  assert.match(stdout, /^✖ A fails \([\d.]+ms\)$/m);
  assert.match(stdout, /^✖ P \([\d.]+ms\)\n {2}'1 subtest failed'$/m);
});

test('t2971: a home red after an undecided runner and then a green second run verify the merge: the hold ends, the ticket closes, and the notice names the likely flake', ahead(async () => {
  const { repo, f, before, run, homeRuns } = undecidedMerge({}, { homes: ['red', 'green'] });
  await run();
  const sha = f.masterHead();
  assert.deepStrictEqual([homeRuns.length, mergeShaOf(repo), git(repo.dir, ['rev-parse', `${sha}^1`])], [2, sha, before]);
  const { at, ...flaky } = f.one().flakyFirstRun;
  assert.deepStrictEqual([flaky, Number.isFinite(at)], [{ names: ['the merge broke this', 'and this one too'], count: 2 }, true]);
  assert.match(f.m._taskListText(f.team, 'done', Date.now()), /^t1 \[done\] hand .* \(flaky first run: the merge broke this; and this one too\)$/m);
  assert.doesNotMatch(f.m._taskListText(f.team, 'open', Date.now()), /flaky/);
  assert.deepStrictEqual([holdOf(repo), f.esc().length, f.one().closedOut, 'mergeError' in f.one(), 'mergeWaiting' in f.one()], [null, 0, true, false, false]);
  const [{ body }] = f.landed();
  const line = body.split('\n').filter((l) => /flake/.test(l));
  assert.strictEqual(line.length, 1, body);
  const m = /^Likely flake: the merge broke this; and this one too\. The first run on this host failed \(3\/5 passing, 2 failing \(exit 1\)\) and a second run of the same commit passed\. Output of the first run: (\S+)\.$/.exec(line[0]);
  assert.ok(m, line[0]);
  assert.match(fsReal.readFileSync(m[1], 'utf8'), /the merge broke this/);
  assert.match(body, /Suite on master after the merge: 5\/5 passing/);
  assert.deepStrictEqual(history(repo).map(({ at, result: { at: ran, ...result }, ...l }) => [l.how, l.tip, result]), [['green', sha, { sha, failing: [] }]]);
}));

test('t2979: _stampFlakyFirstRun — a later clean pass drops the stamp, and names are cut to three on one line', ahead(async () => {
  const f = mkMerge({ repo: mkRepo(), suite: 'green' });
  const stamp = (first) => { f.m._stampFlakyFirstRun(f.team, 't1', first); return f.one().flakyFirstRun; };
  const { names, count } = stamp({ failingNames: ['a\nb', 'x'.repeat(300), 'c', 'd'] });
  assert.deepStrictEqual([names, count], [['a b', 'x'.repeat(120), 'c'], 4]);
  assert.deepStrictEqual(stamp({ failingNames: [], failing: '' }).names, ['the runner reported no test names']);
  assert.strictEqual(stamp(null), undefined);
}));

test('t2979: the open board shows a landed merge as verifying while its suite runs, and then the cause and the held branch', ahead(async () => {
  const boards = [];
  const { repo, f, run } = undecidedMerge({}, { homes: ['silent', 'silent'], during: (x) => boards.push(x.m._taskListText(x.team, 'open', Date.now())) });
  await run();
  assert.match(boards[0], /^t1 \[done\] merge verifying .*\(merge waiting: merging/m);
  assert.match(boards[0], /^master is held: t1 of team team, verifying, since \S+ \(\d+s\) — that run ends the hold itself; if it is gone: \[agent:task verify t1\] or \[agent:task unhold t1\] <reason>$/m);
  assert.strictEqual(holdOf(repo).cause.code, 'no-totals', 'ENTER');
  const after = f.m._taskListText(f.team, 'open', Date.now());
  assert.match(after, /^t1 \[done\] merge unverified: no result /m);
  assert.match(after, /^master is held: t1 of team team, unverified \(no result\), since \S+ \(\d+s\) — \[agent:task verify t1\] or \[agent:task unhold t1\] <reason>$/m);
}));

test('t2971: _settleHold — a held merge re-verified red then green on this host closes out with the flake named beside the re-run', ahead(async () => {
  const c = undecidedMerge({}, { homes: ['silent', 'red', 'green'] });
  await c.run();
  assert.strictEqual(holdOf(c.repo).cause.code, 'no-totals', 'ENTER: held');
  await leadVerb(c.f, 'verify');
  assert.deepStrictEqual([c.homeRuns.length, holdOf(c.repo), c.f.one().closedOut], [3, null, true]);
  assert.match(c.f.landed()[0].body, /\nVerified by a re-run on master at [0-9a-f]{12}, \d+ min after the merge\. Likely flake: the merge broke this; and this one too\. /);
}));

async function redTrunk(earlier, { homes, testRunner = { gate: 'off' }, move = false } = {}) {
  const c = undecidedMerge(testRunner, { homes });
  const { testMergeHold } = require('./lib/merge-hold-fixture');
  const past = testMergeHold();
  const key = await past.keyFor(c.repo.dir, 'master');
  const tested = c.f.masterHead();
  for (const failing of earlier) {
    assert.strictEqual(past.claim(key, { ticket: 't0', team: 'team', teamRoot: c.repo.dir }, 60000).ok, true);
    const how = { how: 'override', by: 'lead', result: { sha: tested, at: 1000, failing } };
    assert.strictEqual(past.release(key, how).ok, true);
  }
  if (move) git(c.repo.dir, ['commit', '-q', '--allow-empty', '-m', 'on the trunk by hand']);
  const before = c.f.masterHead();
  await c.run();
  return { ...c, before, reverted: git(c.repo.dir, ['log', '-1', '--format=%s', 'master']).startsWith('Revert ') };
}

for (const [what, testRunner, homes] of [
  ['this host, for a team with no runner', { gate: 'off' }, ['oldRed']],
  ['this host twice, after an undecided runner', {}, ['oldAndOther', 'oldAndFlake']],
]) {
  test(`t2971: a merge whose failing tests all failed on the trunk before it is kept, unverified, not reverted: ${what}`, ahead(async () => {
    const { repo, f, before, homeRuns, reverted } = await redTrunk([['old one', 'old two']], { testRunner, homes });
    const sha = f.masterHead();
    assert.deepStrictEqual([homeRuns.length, reverted, mergeShaOf(repo), git(repo.dir, ['rev-parse', `${sha}^1`])], [homes.length, false, sha, before]);
    const record = holdOf(repo);
    assert.deepStrictEqual([record.state, record.cause.code, f.one().mergeError, f.one().mergeHold.cause], ['unverified', 'trunk-red', 'unverified', 'trunk-red']);
    const [{ body }] = f.esc();
    assert.deepStrictEqual([f.esc().length, f.landed().length], [1, 0]);
    const names = homes.length === 1 ? 'old one; old two' : 'old one';
    assert.ok(body.includes(`did not decide: trunk already red: ${names}. master was red before this merge: the last suite result for ${before.slice(0, 12)}, the commit it was merged onto (1970-01-01T00:00:01.000Z, recorded with t0), already failed every test `), body);
    assert.strictEqual(/Failed in only one of the two runs, so not confirmed: ([^.]*)\./.exec(body)?.[1], homes.length === 1 ? undefined : 'flaky; old two; flicker');
    assert.ok(body.includes('[agent:task verify t1] runs the suite again') && body.includes('[agent:task unhold t1] <reason> ends the hold'), body);
    assert.ok(body.includes('Nothing was reverted') && body.includes('the next merge is then compared with this result'), body);
    assert.ok(!/No suite result for/.test(body), body);
  }));
}

test('t2971: a runner red on tests that already failed on the trunk is kept too', ahead(async () => {
  for (const [earlier, kept] of [[['box only'], true], [['another'], false]]) {
    const c = undecidedMerge();
    c.f.deps.getSuiteClient = () => boxMergeClient('red', []).client;
    const { testMergeHold } = require('./lib/merge-hold-fixture');
    const past = testMergeHold();
    const key = await past.keyFor(c.repo.dir, 'master');
    past.claim(key, { ticket: 't0' }, 60000);
    past.release(key, { how: 'override', result: { sha: c.before, at: 1000, failing: earlier } });
    await c.run();
    assert.deepStrictEqual([c.homeRuns.length, c.f.one().mergeError], [0, kept ? 'unverified' : 'suite']);
    assert.strictEqual((holdOf(c.repo) || { cause: {} }).cause.code, kept ? 'trunk-red' : undefined);
  }
}));

for (const [what, earlier, over, code] of [
  ['one failing name is new', [['old one', 'old two']], { homes: ['oldAndNew'] }, 'reverted'],
  ['a new name fails in both home runs', [['old one', 'old two']], { homes: ['oldAndNew', 'oldAndNew'], testRunner: {} }, 'reverted'],
  ['there is no earlier result', [], { homes: ['oldRed'] }, 'reverted'],
  ['the earlier result is for another tip', [['old one', 'old two']], { homes: ['oldRed'], move: true }, 'reverted'],
  ['a later result for the same tip was green', [['old one', 'old two'], []], { homes: ['oldRed'] }, 'reverted'],
  ['the earlier list was cut before the name that fails now', [manyNames(200)], { homes: ['manyFew'] }, 'reverted'],
  ['the name that fails now is in the cut earlier list', [manyNames(200)], { homes: ['manyFirst'] }, 'trunk-red'],
  ['the list of this run itself reached the cap', [manyNames(200)], { homes: ['many'] }, 'reverted'],
  ['the list of this run is one short of the cap', [manyNames(200)], { homes: ['many199'] }, 'trunk-red'],
  ['this run counted more failures than it named', [['old one']], { homes: ['uncounted'] }, 'reverted'],
  ['this run also had an error outside any test', [['old one']], { homes: ['escaped'] }, 'reverted'],
  ['the output of this run was cut', [['old one']], { homes: ['cutOff'] }, 'reverted'],
  ['this run named no test', [['old one']], { homes: ['nameless'] }, 'reverted'],
  ['this run named only a parent of the test that failed', [['old one']], { homes: ['onlyParent'] }, 'reverted'],
  ['a parent in the list of this run pushed a new name past the cap', [manyNames(200)], { homes: ['hiddenNew'] }, 'reverted'],
  ['a new failure has the title of an old one in another describe', [['rejects empty']], { homes: ['twoDescribes'] }, 'reverted'],
  ['a new failure has the title of a failing parent', [['old one']], { homes: ['leafLikeParent'] }, 'reverted'],
  ['the old failure is reported with its parent', [['old one']], { homes: ['oldInParent'] }, 'trunk-red'],
  ['the first home run counted more failures than it named', [['old one']], { homes: ['uncounted', 'oldOne'], testRunner: {} }, 'reverted'],
]) {
  test(`t2971: trunk already red — ${what}: ${code}`, ahead(async () => {
    const { repo, f, homeRuns, preRuns, reverted } = await redTrunk(earlier, over);
    assert.strictEqual(homeRuns.length, over.homes.length);
    const record = holdOf(repo);
    assert.deepStrictEqual([reverted ? 'reverted' : record.cause.code, f.one().mergeError], [code, code === 'reverted' ? 'suite' : 'unverified']);
    const unmatched = !earlier.length || !!over.move;
    assert.strictEqual(/\nNo suite result for master at [0-9a-f]{12}, the commit it was merged onto, was on record, so the suite ran there before the revert: 5\/5 passing/.test(f.esc()[0].body), unmatched, f.esc()[0].body);
    assert.strictEqual(preRuns.length, unmatched ? 1 : 0);
  }));
}

test('t2971: the names a kept merge failed on are what the next merge is compared with, once its hold is ended by hand', ahead(async () => {
  const { repo, f, run } = landingFixture('crash');
  await run();
  const sha = f.masterHead();
  plantRunner(repo, 'oldRed');
  git(repo.dir, ['commit', '-q', '--allow-empty', '-m', 'on top']);
  const tip = f.masterHead();
  await leadVerb(f, 'verify');
  assert.deepStrictEqual(holdOf(repo).runs.map((r) => [r.code, r.tested, r.failing]), [['no-totals', sha, undefined], ['red-reverify', tip, ['old one', 'old two']]]);
  trunkBranch(repo, 2);
  addMergeTicket(f, repo, 't2', 'tl-2', { mergeError: undefined, mergeHold: undefined, events: [] });
  await leadVerb(f, 'unhold', { body: 'a stale test on the trunk' });
  await f.m._queueAutoMerge(f.team, 't2', LANDED, ACCEPT);
  const record = holdOf(repo);
  assert.deepStrictEqual([record.merges[0].ticket, record.merges[0].headBefore, record.cause.code], ['t2', tip, 'trunk-red']);
  assert.ok(record.cause.detail.includes('recorded with t1)'), record.cause.detail);
}));

test('t2971: a revert keeps what the trunk already failed on, so the next merge onto it is not reverted for the same test', ahead(async () => {
  const { repo, f, before, reverted, homeRuns } = await redTrunk([['old one', 'old two']], { homes: ['oldAndNew', 'oldRed'] });
  const tip = f.masterHead();
  assert.deepStrictEqual([reverted, tip === before], [true, false], 'ENTER: the first merge was reverted onto a new tip');
  trunkBranch(repo, 2);
  addMergeTicket(f, repo, 't2', 'tl-2', { mergeError: undefined, mergeHold: undefined, events: [] });
  await f.m._queueAutoMerge(f.team, 't2', LANDED, ACCEPT);
  const record = holdOf(repo);
  assert.deepStrictEqual([homeRuns.length, record.merges[0].ticket, record.merges[0].headBefore, record.cause.code], [2, 't2', tip, 'trunk-red']);
  assert.ok(record.cause.detail.includes('(1970-01-01T00:00:01.000Z, '), record.cause.detail);
}));

test('t2971: _tellHoldRun — a lead of another team whose verify ends in a revert is told too that the pre-merge tree was measured first', ahead(async () => {
  const two = twoTeams();
  const { repo, f } = await heldFixture({ extraDeps: two.extraDeps });
  const beta = two.fill(f);
  await f.m._queueAutoMerge(beta, 't2', LANDED, ACCEPT);
  plantRunner(repo, 'oldRed');
  await leadVerb(f, 'verify', { id: 't2', team: beta });
  const notes = f.gated.filter((g) => /The merge was REVERTED as/.test(g.body));
  assert.deepStrictEqual(notes.map((g) => g.target), ['b-lead']);
  assert.match(notes[0].body, /\nNo suite result for master at [0-9a-f]{12}, the commit it was merged onto, was on record, so the suite ran there before the revert: /);
}));

test('t2971: a slow test and a parent whose titles end in a duration are still kept apart from the failing tests', ahead(async () => {
  const { repo, run } = undecidedMerge({}, { homes: ['slowTitleA', 'slowTitleB'] });
  await run();
  assert.strictEqual(holdOf(repo).cause.code, 'red-then-other');
}));
