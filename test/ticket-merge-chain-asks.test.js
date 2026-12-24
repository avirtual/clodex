'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { bootLoop, holdFile, holdNotes, holdOf, hostHoldFor, leadVerb, undecidedMerge } = require('./lib/ticket-auto-merge-fixture');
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
