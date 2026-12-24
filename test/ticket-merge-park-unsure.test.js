'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { git, hostHoldFor, bootLoop, LANDED, ACCEPT } = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture } = require('./lib/merge-candidate-fixture');
const { testMergeHold } = require('./lib/merge-hold-fixture');

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const UNSURE = { tickets: ['t1', 't2'], sha: SHA, why: 'head-mismatch: the head could not be read' };
const FACTS = 'The merge of t1 and t2 in one run passed its suite as a1b2c3d4e5f6, its last commit. Publishing it was refused (head-mismatch: the head could not be read), and git could not say whether it landed.';

async function queueUnsure(c) {
  c.f.m._queueAutoMerge(c.f.team, 't1', { ...LANDED, reworkRound: 0 }, ACCEPT, null, UNSURE);
  await c.f.m._mergeChain;
}

const land = (c) => git(c.repo.dir, ['merge', '-q', '--no-ff', '-m', 'Merge tl-1', 'tl-1']);

function carried(c) {
  const bodies = c.f.esc().map((g) => g.body);
  assert.strictEqual(bodies.length, 1, JSON.stringify(bodies));
  assert.match(bodies[0], /could not be built \(already-merged\)/);
  assert.ok(bodies[0].includes(FACTS), bodies[0]);
  assert.ok(bodies[0].includes(`if ${SHA} is there`), bodies[0]);
  assert.strictEqual('mergeUnsure' in c.f.one(), false);
}

async function parked(over = {}) {
  const c = candidateFixture(['green'], over);
  const other = testMergeHold();
  const key = await other.keyFor(c.repo.dir, 'master');
  assert.strictEqual(other.claim(key, { ticket: 't9', team: 'other' }, 60000).ok, true);
  await queueUnsure(c);
  assert.deepStrictEqual([c.f.one().mergeWaiting, c.f.one().mergeUnsure], ['trunk-held', UNSURE], 'ENTER: parked behind the hold');
  land(c);
  c.release = () => other.release(key, { how: 'override' });
  return c;
}

test('t3051: _parkHeldMerge — a merge parked behind a held trunk still names the unclear publish when it runs', async () => {
  const c = await parked();
  c.release();
  await c.retries.drain();
  carried(c);
});

test('t3051: _requeueMergeAtBoot — a parked merge still names the unclear publish after a relaunch', async () => {
  const c = await parked({ bootTeams: true, ticketOver: { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined } });
  Object.assign(c.f.m, { _mergeTrunkHeld: new Map(), _mergeChain: undefined, _mergePending: 0, _mergeHeld: [], _mergeTurns: undefined });
  c.release();
  await bootLoop(c.f);
  await c.f.m._mergeChain;
  carried(c);
});

function busyOnce(c) {
  let pids = [4242];
  c.f.m._suiteLockHolder = () => (pids.length ? { pid: pids.shift() } : null);
}

test('t3071: _autoMergeTicket — a merge deferred on a busy suite lock keeps the unclear publish on the row', async () => {
  const c = candidateFixture(['green']);
  busyOnce(c);
  await queueUnsure(c);
  assert.deepStrictEqual([c.f.one().mergeWaiting, c.f.one().mergeUnsure], ['suite-in-flight', UNSURE]);
});

test('t3071: _autoMergeTicket — the retry after a busy suite lock still names the unclear publish', async () => {
  const c = candidateFixture(['green']);
  busyOnce(c);
  await queueUnsure(c);
  assert.strictEqual(c.f.one().mergeWaiting, 'suite-in-flight', 'ENTER: deferred on the lock');
  land(c);
  await c.retries.drain();
  carried(c);
});

test('t3071: _autoMergeTicket — a deferred merge with no unclear publish gains none', async () => {
  const c = candidateFixture(['green']);
  busyOnce(c);
  c.f.m._queueAutoMerge(c.f.team, 't1', { ...LANDED, reworkRound: 0 }, ACCEPT);
  await c.f.m._mergeChain;
  assert.deepStrictEqual([c.f.one().mergeWaiting, 'mergeUnsure' in c.f.one()], ['suite-in-flight', false], 'ENTER: deferred on the lock');
  land(c);
  await c.retries.drain();
  const bodies = c.f.esc().map((g) => g.body);
  assert.strictEqual(bodies.length, 1, JSON.stringify(bodies));
  assert.match(bodies[0], /could not be built \(already-merged\)/);
  assert.doesNotMatch(bodies[0], /in one run passed its suite/);
});

test('t3051: holdForRestart — a merge held for a restart still names the unclear publish when the hold ends', async () => {
  const c = candidateFixture(['green']);
  const hold = hostHoldFor(c.f);
  hold.onWaitEvent({ phase: 'armed', requesters: ['lead'] });
  await queueUnsure(c);
  assert.deepStrictEqual([c.f.one().mergeWaiting, c.f.one().mergeUnsure, c.f.m._mergeHostHeld.size], ['queued', UNSURE, 1], 'ENTER: held for the restart');
  land(c);
  c.f.deps.hostHold = null;
  c.f.m._resumeHostHeldMerges();
  await c.f.m._mergeChain;
  carried(c);
});
