'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { addMergeTicket, bootLoop, holdFile, holdNotes, holdOf, hostHoldFor, leadVerb, trunkBranch, twoTeams, undecidedMerge, ACCEPT, LANDED } = require('./lib/ticket-auto-merge-fixture');
const { testMergeHold } = require('./lib/merge-hold-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const realGit = require('../git-worktree');

async function queuedVerify(verb = {}) {
  const teamsDir = mkTmpRoot('clodex-chain-asks-');
  const c = undecidedMerge({ fallback: 'hold' }, { bootTeams: true, extraDeps: { teamsDir } });
  await c.run();
  const { f, repo } = c;
  assert.deepStrictEqual([holdOf(repo).state, holdOf(repo).cause.code], ['unverified', 'runner-undecided'], 'ENTER: the trunk is held');
  c.file = path.join(teamsDir, 'team', 'chain-asks.json');
  c.asks = () => JSON.parse(fs.readFileSync(c.file, 'utf8'));
  f.m._onMergeChain({ team: 'gamma', ticketId: 't8' }, 'another merge', () => new Promise((r) => { c.open = r; }));
  c.verified = leadVerb(f, 'verify', verb);
  while (!f.m._holdVerifyQueued || !f.m._holdVerifyQueued.size) await new Promise(setImmediate);
  c.before = holdNotes(f).length;
  c.stopApp = () => {
    fs.writeFileSync(c.file, JSON.stringify(c.asks().map((a) => ({ ...a, owner: { ...a.owner, instance: 'stopped' } }))));
    Object.assign(f.m, { _mergeChain: undefined, _mergePending: 0, _mergeHeld: [], _mergeTurns: undefined, _holdVerifyQueued: undefined });
  };
  c.told = () => holdNotes(f).slice(c.before).filter((g) => /the verify of master you asked for/.test(g.body));
  return c;
}

const DROPPED = /^\[ticket t1 MERGE HOLD\] the verify of master you asked for at \d{4}-\S+Z had not started when the app stopped, so it was dropped and nothing was run\. /;

for (const [what, verb, next] of [
  ['a verify', {}, '[agent:task verify t1] asks for it again.'],
  ['a verify at home', { home: true, body: 'no runner' }, '[agent:task verify t1 home] <reason> asks for it again.'],
]) {
  test(`t3034: _tellDroppedAsk — ${what} still queued when the app stops is reported to its asker at boot, once, with how to ask again`, async () => {
    const c = await queuedVerify(verb);
    assert.deepStrictEqual(c.asks().map((a) => [a.kind, a.by, a.ticket, a.target]), [['verify', 'lead', 't1', 'master']]);
    const asked = c.asked();
    c.stopApp();
    await bootLoop(c.f);
    assert.deepStrictEqual(c.told().map((g) => [g.target, DROPPED.test(g.body), g.body.replace(DROPPED, '')]), [['lead', true, next]]);
    assert.deepStrictEqual([c.asks(), c.asked(), holdOf(c.repo).state], [[], asked, 'unverified']);
    await bootLoop(c.f);
    assert.strictEqual(c.told().length, 1);
  });
}

test('t3034: _tellDroppedVerify — a dropped verify says so when the hold is gone, and when the loop verifies it by itself', async () => {
  const gone = await queuedVerify();
  gone.stopApp();
  const holds = testMergeHold();
  holds.release(await holds.keyFor(gone.repo.dir, 'master'), { how: 'override' });
  await bootLoop(gone.f);
  assert.deepStrictEqual(gone.told().map((g) => g.body.replace(DROPPED, '')), ['master is not held any more, so there is nothing to verify.']);

  const auto = await queuedVerify();
  auto.stopApp();
  const record = holdOf(auto.repo);
  fs.writeFileSync(holdFile(auto.repo), JSON.stringify({ ...record, cause: { ...record.cause, code: 'restart' } }));
  await bootLoop(auto.f);
  await auto.f.m._mergeChain;
  assert.match(auto.told()[0].body, /The loop now runs the suite on master again by itself, once, .*\[agent:task verify t1\] asks for it again\.$/);
});

test('t3034: _noteChainAsk — a verify that starts, or is refused at its turn, leaves nothing to report', async () => {
  const c = await queuedVerify();
  let during = null;
  const real = c.f.m._verifyLandedMerge;
  c.f.m._verifyLandedMerge = function (...a) { during = [c.asks(), holdOf(c.repo).owner.forTicket]; return real.apply(this, a); };
  c.open();
  await c.verified;
  assert.deepStrictEqual([during, c.asks()], [[[], 't1'], []]);

  const r = await queuedVerify();
  hostHoldFor(r.f).onWaitEvent({ phase: 'armed', requesters: ['lead'] });
  r.open();
  assert.match((await r.verified).join('\n'), /a restart is waiting on this host, so ask again after it; nothing was started/);
  assert.deepStrictEqual(r.asks(), []);
});

test('t3034: a queued verify of an app that still runs is not reported by another boot', async () => {
  const c = await queuedVerify();
  await bootLoop(c.f);
  assert.deepStrictEqual([c.told(), c.asks().length], [[], 1]);
  c.open();
  await c.verified;
});

const askOver = (c, over) => fs.writeFileSync(c.file, JSON.stringify(c.asks().map((a) => ({ ...a, ...over(a) }))));
function bootClock(c, { run }) {
  const clock = { now: 0, waits: [] };
  clock.step = () => { const { fn, ms } = clock.waits.shift(); clock.now += ms; fn(); };
  c.f.m._mergeRetryNow = () => clock.now;
  c.f.m._scheduleMergeRetry = (fn, ms) => { clock.waits.push({ fn, ms }); if (run) setImmediate(clock.step); return null; };
  return clock;
}

test('t3036: _requeueWaitingMerges — a dropped ask that carries another host name is told at the first boot after its deadline', async () => {
  const c = await queuedVerify();
  c.stopApp();
  askOver(c, (a) => ({ owner: { ...a.owner, host: 'renamed-by-the-network' } }));
  await bootLoop(c.f);
  assert.deepStrictEqual([c.told(), c.asks().length], [[], 1], 'ENTER: before its deadline it may be another host\'s');
  askOver(c, (a) => ({ owner: { ...a.owner, deadline: Date.now() - 1 } }));
  await bootLoop(c.f);
  assert.deepStrictEqual([c.told().map((g) => [g.target, DROPPED.test(g.body)]), c.asks()], [[['lead', true]], []]);
});

for (const [what, ask, said] of [
  ['verify', {}, /^\[ticket t1 MERGE HOLD\] the verify of master old-lead \(not running now\) asked for at \d{4}-\S+Z had not started .*\[agent:task verify t1\] asks for it again\.$/],
  ['staging check', { kind: 'check', branch: 'stage-1' }, /^\[staging check\] stage-1: the check old-lead \(not running now\) asked for at \d{4}-\S+Z was queued or running .*\[agent:team staging check\] asks for it again\.$/],
]) {
  test(`t3036: _tellDroppedAsk — a dropped ${what} whose asker is gone is told to the team's lead, once, and the next boot waits on nothing`, async () => {
    const c = await queuedVerify();
    c.stopApp();
    askOver(c, () => ({ ...ask, by: 'old-lead' }));
    const clock = bootClock(c, { run: true });
    const from = c.f.gated.length;
    await bootLoop(c.f);
    const waited = clock.now;
    assert.ok(waited > 0, 'ENTER: the boot gave the asker time to come back');
    const told = () => c.f.gated.slice(from).filter((g) => /asked for at/.test(g.body));
    assert.deepStrictEqual(told().map((g) => [g.target, said.test(g.body)]), [['lead', true]], JSON.stringify(told()));
    assert.deepStrictEqual(c.asks(), []);
    await bootLoop(c.f);
    assert.deepStrictEqual([told().length, clock.now], [1, waited]);
  });
}

test('t3036: _requeueWaitingMerges — a held trunk is verified again while a dropped ask still waits for its asker, and the later notice does not say that verify is about to run', async () => {
  const c = await queuedVerify();
  c.stopApp();
  askOver(c, () => ({ by: 'old-lead' }));
  const record = holdOf(c.repo);
  fs.writeFileSync(holdFile(c.repo), JSON.stringify({ ...record, cause: { ...record.cause, code: 'restart' } }));
  const asked = c.asked();
  const clock = bootClock(c, { run: false });
  const booted = bootLoop(c.f);
  const ended = () => c.asked() > asked && holdOf(c.repo).state === 'unverified';
  for (let i = 0; i < 400 && !ended(); i += 1) await realGit.git(process.cwd(), ['--version']);
  assert.deepStrictEqual([c.asked(), holdOf(c.repo).cause.code, clock.waits.length, c.asks().length], [asked + 1, 'runner-undecided', 1, 1]);
  clock.now += 24 * 60 * 60 * 1000;
  clock.step();
  await booted;
  const told = holdNotes(c.f).slice(c.before).filter((g) => /old-lead \(not running now\) asked for/.test(g.body));
  assert.deepStrictEqual(told.map((g) => [g.target, /The loop now runs/.test(g.body)]), [['lead', false]]);
});

test('t3039: _tellDroppedVerify — a lead who was told that the loop could not run the suite is not then told that it runs it now', async () => {
  const c = await queuedVerify();
  c.stopApp();
  askOver(c, () => ({ by: 'old-lead' }));
  const record = holdOf(c.repo);
  fs.writeFileSync(holdFile(c.repo), JSON.stringify({ ...record, cause: { ...record.cause, code: 'restart' } }));
  fs.writeFileSync(path.join(c.repo.dir, 'base.txt'), 'changed by hand\n');
  const asked = c.asked();
  const clock = bootClock(c, { run: false });
  const booted = bootLoop(c.f);
  for (let i = 0; i < 400 && !holdOf(c.repo).cause.refusalTold; i += 1) await realGit.git(process.cwd(), ['--version']);
  assert.deepStrictEqual([c.asked(), holdOf(c.repo).state, holdOf(c.repo).cause.code, holdOf(c.repo).cause.refusalTold, clock.waits.length], [asked, 'unverified', 'restart', true, 1], 'ENTER: refused and told, and the ask still waits');
  clock.now += 24 * 60 * 60 * 1000;
  clock.step();
  await booted;
  const notes = holdNotes(c.f).slice(c.before);
  assert.deepStrictEqual(notes.map((g) => [g.target, /the loop could not run the suite on master again by itself: .* has uncommitted changes/.test(g.body), /old-lead \(not running now\) asked for/.test(g.body), /The loop now runs/.test(g.body)]),
    [['lead', true, false, false], ['lead', false, true, false]]);
});

const ASKER = { by: 'old-lead', trigger: 'verify', ticket: 't1' };
async function owedAsker(over = {}) {
  const c = undecidedMerge({ fallback: 'hold' }, { bootTeams: true });
  await c.run();
  const { f, repo } = c;
  const record = holdOf(repo);
  c.record = { ...record, cause: { ...record.cause, code: 'restart' } };
  c.put = (r, target) => fs.writeFileSync(holdFile(repo, target), JSON.stringify(r));
  c.put({ ...c.record, cause: { ...c.record.cause, asker: ASKER }, ...over });
  const from = f.gated.length;
  c.told = () => f.gated.slice(from).filter((g) => /the suite run .* asked for on/.test(g.body));
  c.begun = [];
  const real = f.m._reverifyAtBoot;
  f.m._reverifyAtBoot = function begin(key, ...a) {
    c.begun.push([path.basename(key.ref), c.told().length]);
    return key.ref.endsWith('/master') ? real.call(this, key, ...a) : Promise.resolve();
  };
  c.relaunch = async () => { await bootLoop(f); await f.m._mergeChain; };
  return c;
}
const STALE = /^\[ticket t1 MERGE HOLD\] the suite run old-lead \(not running now\) asked for on master did not end its hold: .*\[agent:task verify t1\]/;

test('t3039: _requeueWaitingMerges, _tellStaleAsker — a gone asker delays only the re-check of the trunk it asked about; the lead is told once, before that re-check, and the next start waits on nothing', async () => {
  const c = await owedAsker();
  c.put(c.record, 'zeta');
  const asked = c.asked();
  const clock = bootClock(c, { run: false });
  const booted = c.relaunch();
  for (let i = 0; i < 400 && !c.begun.length; i += 1) await realGit.git(process.cwd(), ['--version']);
  assert.deepStrictEqual([c.begun, clock.now, clock.waits.length, c.told(), holdOf(c.repo).cause.asker], [[['zeta', 0]], 0, 1, [], ASKER]);
  clock.now += 24 * 60 * 60 * 1000;
  clock.step();
  await booted;
  assert.deepStrictEqual(c.begun, [['zeta', 0], ['master', 1]]);
  assert.deepStrictEqual(c.told().map((g) => [g.target, STALE.test(g.body), /by itself, once, and reports the result; /.test(g.body)]), [['lead', true, true]], JSON.stringify(c.told()));
  assert.deepStrictEqual([c.asked(), holdOf(c.repo).cause.code, 'asker' in holdOf(c.repo).cause], [asked + 1, 'runner-undecided', false]);
  const then = clock.now;
  await c.relaunch();
  assert.deepStrictEqual([c.told().length, clock.now, clock.waits], [1, then, []]);
});

test('t3039: _keepUnverifiedMerge — a notice that reached neither the asker nor the lead is still owed after the re-check, and the next start gives it', async () => {
  const c = await owedAsker();
  bootClock(c, { run: true });
  const { m } = c.f;
  const real = m._gatedDeliver;
  const refused = [];
  m._gatedDeliver = (to, from, body, ...a) => { if (!/old-lead \(not running now\)/.test(body)) return real(to, from, body, ...a); refused.push(to); return { error: 'not there' }; };
  await c.relaunch();
  assert.deepStrictEqual([refused, holdOf(c.repo).cause.code, holdOf(c.repo).cause.asker, c.told()], [['lead'], 'runner-undecided', ASKER, []]);
  m._gatedDeliver = real;
  await c.relaunch();
  await c.relaunch();
  assert.deepStrictEqual([c.told().map((g) => g.target), 'asker' in holdOf(c.repo).cause], [['lead'], false]);
});

test('t3039: _normaliseDeadHold — a notice still owed when the loop\'s own re-check is cut short is given at the next start', async () => {
  const c = await owedAsker();
  const { owner, cause } = holdOf(c.repo);
  c.f.seat('old-lead');
  c.put({ ...c.record, state: 'verifying', cause, owner: { ...owner, instance: 'stopped', trigger: 'boot', by: 'ticket-loop' }, auto: { crash: 1 } });
  await c.relaunch();
  assert.deepStrictEqual([c.begun, holdOf(c.repo).cause.code], [[], 'crash'], 'ENTER: the run that was cut short is over');
  assert.deepStrictEqual(c.told().map((g) => [g.target, /the suite run you asked for on master/.test(g.body)]), [['old-lead', true]]);
  assert.strictEqual('asker' in holdOf(c.repo).cause, false);
});

test('t3051: _requeueWaitingMerges — a gone lead of another team with a waiting merge delays only the re-check of its own trunk', async () => {
  const two = twoTeams();
  const c = undecidedMerge({ fallback: 'hold' }, { extraDeps: two.extraDeps });
  await c.run();
  const { f, repo } = c;
  trunkBranch(repo, 2);
  addMergeTicket(f, repo, 't2', 'tl-2', { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined });
  const beta = two.fill(f);
  await f.m._queueAutoMerge(beta, 't2', LANDED, ACCEPT);
  assert.strictEqual(f.one('t2').mergeWaiting, 'trunk-held', 'ENTER: t2 of the other team waits');
  f.m.sessions.delete('b-lead');
  const record = holdOf(repo);
  const due = { ...record, cause: { ...record.cause, code: 'restart' } };
  fs.writeFileSync(holdFile(repo, 'zeta'), JSON.stringify(due));
  fs.writeFileSync(holdFile(repo, 'eta'), JSON.stringify({ ...due, merges: [{ ...due.merges[0], ticket: 't2', team: 'beta' }] }));
  const begun = [];
  f.m._reverifyAtBoot = async (key) => { begun.push(path.basename(key.ref)); };
  const clock = bootClock(c, { run: false });
  const booted = bootLoop(f);
  for (let i = 0; i < 400 && !begun.length; i += 1) await realGit.git(process.cwd(), ['--version']);
  assert.deepStrictEqual([begun, clock.now, clock.waits.length], [['zeta'], 0, 1]);
  clock.now += 24 * 60 * 60 * 1000;
  clock.step();
  await booted;
  assert.deepStrictEqual(begun, ['zeta', 'eta']);
});

const chainLines = (c) => c.f.logs.map((l) => l.msg).filter((m) => m.startsWith('chain-asks.json'));
const NEXT = { kind: 'verify', by: 'lead', ticket: 't2', target: 'master' };

test('_readChainAsks: a cut file is moved aside at boot and its bytes are kept', async () => {
  for (const [bytes, why] of [['[{"id":"t1","kind":"verify","by":"le', 'could not be parsed'], ['{}', 'has the wrong shape']]) {
    const c = await queuedVerify();
    c.stopApp();
    fs.writeFileSync(c.file, bytes);
    await bootLoop(c.f);
    c.f.m._noteChainAsk({ name: 'team' }, NEXT)();
    const aside = fs.readdirSync(path.dirname(c.file)).filter((f) => f.startsWith('chain-asks.json.corrupt-'));
    assert.strictEqual(aside.length, 1);
    assert.strictEqual(fs.readFileSync(path.join(path.dirname(c.file), aside[0]), 'utf8'), bytes);
    assert.deepStrictEqual(chainLines(c), [`chain-asks.json ${why}; moved aside to ${aside[0]}`]);
  }
});

test('_readChainAsks: a file that cannot be opened is left in place and a new ask does not overwrite it', { skip: process.getuid && process.getuid() === 0 }, async () => {
  const c = await queuedVerify();
  c.stopApp();
  fs.writeFileSync(c.file, '[{"id":"t1","kind":"verify"}]');
  fs.chmodSync(c.file, 0);
  await bootLoop(c.f);
  c.f.m._noteChainAsk({ name: 'team' }, NEXT)();
  fs.chmodSync(c.file, 0o600);
  c.f.m._noteChainAsk({ name: 'team' }, NEXT);
  assert.strictEqual(fs.readFileSync(c.file, 'utf8'), '[{"id":"t1","kind":"verify"}]');
  assert.deepStrictEqual(chainLines(c), ['chain-asks.json could not be read (EACCES); saves to it are refused']);
});
