'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { ticketStep, stepText, stepHold, readSuiteLock } = require('../ticket-step');
const { mergeMark } = require('../merge-hold');
const { createSuiteLock } = require('../scripts/run-tests.js');
const { mkTmpRoot } = require('./lib/tmp-roots');

const NOW = 1_800_000_000_000;
const ago = (min) => NOW - min * 60000;
const open = (over) => ({ id: 't1', state: 'open', assignee: 'hand-1', role: 'hand', startedAt: ago(90), ...over });
const done = (over) => ({ id: 't1', state: 'done', assignee: 'hand-1', role: 'hand', startedAt: ago(90), closedAt: ago(60), lastActivityAt: ago(3), ...over });
const suite = (over = {}) => done({ loopStep: 'verify', verifyPhase: { phase: 'suite', since: ago(11), run: 1 }, runnerPid: 50, ...over });
const hold = (state, over = {}) => ({ state, ref: 'master', since: ago(6), text: null, ...over });
const escalated = (step, min) => ({ kind: 'escalated', by: 'ticket-loop', at: ago(min), step });
const FREE = { holder: null, queue: [] };

const TABLE = [
  ['a seat at work', open(), null, FREE, 'working', 'working', null],
  ['sent back', open({ reworkRound: 2 }), null, FREE, 'rework', 'rework, round 2', null],
  ['its own run holds the lock', suite(), null, { holder: { pid: 50, since: ago(4) }, queue: [] }, 'checking', 'checking: suite running (4m)', ago(4)],
  ['a run with no local runner (a box)', suite({ runnerPid: undefined }), null, { holder: { pid: 9, since: ago(4) }, queue: [60] }, 'checking', 'checking: suite running (11m)', ago(11)],
  ['an own-scope run takes no lock', suite({ staging: 's' }), null, { holder: { pid: 9, since: ago(4) }, queue: [] }, 'checking', 'checking: suite running (11m)', ago(11)],
  ['nobody holds the lock yet', suite(), null, FREE, 'checking', 'checking: suite running (11m)', ago(11)],
  ['third in the queue', suite(), null, { holder: { pid: 9, since: ago(4) }, queue: [60, 50, 70] }, 'suite-wait', 'checking: waiting for the suite, 2 runs ahead (11m)', ago(11)],
  ['next in the queue', suite(), null, { holder: { pid: 9, since: ago(4) }, queue: [50] }, 'suite-wait', 'checking: waiting for the suite, 1 run ahead (11m)', ago(11)],
  ['the queue cannot be read', suite(), null, { holder: { pid: 9, since: ago(4) }, queue: null }, 'suite-wait', 'checking: waiting for the suite (11m)', ago(11)],
  ['an automatic box retry is armed', done({ loopStep: 'verify', verifyHold: { step: 'verify: box' }, boxRetry: { attempts: 1 } }), null, FREE, 'suite-wait', 'checking: waiting for the suite (3m)', ago(3)],
  ['a reviewer is starting', done({ loopStep: 'review', reviewRound: 1, verifyPhase: { phase: 'reviewer', since: ago(2) } }), null, FREE, 'review', 'in review, round 2 (2m)', ago(2)],
  ['a reviewer is at work', done({ loopStep: 'review', reviewRound: 1 }), null, FREE, 'review', 'in review, round 2 (3m)', ago(3)],
  ['a reviewer is at work with no suite behind it', done({ loopStep: 'review', reviewRound: 1, suiteAfterAccept: true }), null, FREE, 'review', 'in review, round 2, suite after ACCEPT (3m)', ago(3)],
  ['the checks before a review-first review', done({ loopStep: 'verify', suiteAfterAccept: true }), null, FREE, 'review', 'checking: its review comes next (3m)', ago(3)],
  ['accepted, in the merge queue', done({ mergeWaiting: 'queued' }), null, FREE, 'merge-queued', 'accepted: merge queued', null],
  ['the merge waits for the lock', done({ mergeWaiting: 'suite-in-flight' }), null, FREE, 'merge-queued', 'accepted: merge queued', null],
  ['its would-be merge is tested', done({ mergeWaiting: 'testing-candidate', lastActivityAt: ago(4) }), null, FREE, 'merge-testing', 'accepted: testing its merge (4m)', ago(4)],
  ['its would-be merge waits for a restarting runner', done({ mergeWaiting: 'testing-candidate', mergeRetry: { attempts: 1, of: 6, since: ago(3), code: 'runner-restart' } }), null, FREE, 'merge-testing', 'accepted: runner restarting, retry 2 of 6 (3m)', ago(3)],
  ['the landed merge waits for a busy runner', done({ mergeWaiting: 'merging', mergeRetry: { attempts: 0, of: 6, since: ago(7), code: 'queue-budget' } }), hold('verifying'), FREE, 'merge-verifying', 'merged: runner busy, retry 1 of 6 (7m)', ago(7)],
  ['the merge has its claim', done({ mergeWaiting: 'queued' }), hold('claimed'), FREE, 'merging', 'accepted: merging', null],
  ['another merge holds the branch', done({ mergeWaiting: 'trunk-held', mergeWaitingHold: { ref: 'refs/heads/master', ticket: 't123' }, lastActivityAt: ago(48) }), hold(null), FREE, 'merge-held', "accepted: waiting on t123's unverified merge (48m)", ago(48)],
  ['another merge on the branch is still being verified', done({ mergeWaiting: 'trunk-held', mergeWaitingHold: { ref: 'refs/heads/master', ticket: 't123', live: true } }), null, FREE, 'merge-held', "accepted: waiting on t123's merge, which is being verified (3m)", ago(3)],
  ['a merge of another team holds it', done({ team: 'a', mergeWaiting: 'trunk-held', mergeWaitingHold: { ref: 'refs/heads/master', ticket: 't9', team: 'b' } }), null, FREE, 'merge-held', "accepted: waiting on t9 of team b's unverified merge (3m)", ago(3)],
  ['a merge of no ticket holds it', done({ mergeWaiting: 'trunk-held', mergeWaitingHold: { ref: 'refs/heads/master', ticket: null } }), null, FREE, 'merge-held', 'accepted: waiting on an unverified merge on master (3m)', ago(3)],
  ['merged, the suite runs on it', done({ mergeWaiting: 'merging', mergeWaitingSha: 'abc' }), hold('claimed'), FREE, 'merge-verifying', 'merged: verifying on master (3m)', ago(3)],
  ['verified again by the lead', done({ mergeError: 'unverified' }), hold('verifying'), FREE, 'merge-verifying', 'merged: verifying on master (6m)', ago(6)],
  ['the merge was not verified', done({ mergeError: 'unverified', events: [escalated('merge: unverified', 5)] }), hold('unverified', { text: 'merge unverified: run cut short' }), FREE, 'merge-unverified', 'merge not verified: run cut short', null],
  ['the loop gave up, delivered', done({ events: [{ kind: 'done', at: ago(60) }, escalated('verify: suite', 5), { kind: 'nudge', at: ago(1) }] }), null, FREE, 'stopped', 'stopped: needs the lead (verify: suite)', null],
  ['the loop gave up with the phase left behind', suite({ loopStep: undefined, events: [escalated('verify: suite', 5)] }), null, FREE, 'stopped', 'stopped: needs the lead (verify: suite)', null],
  ['held for the hand', done({ loopStep: 'verify', verifyHold: { step: 'verify: artifact' } }), null, FREE, 'stopped', 'stopped: needs the lead (verify: artifact)', null],
  ['the merge broke the suite', done({ mergeError: 'suite' }), null, FREE, 'stopped', 'stopped: needs the lead (merge: suite)', null],
  ['the spec never started a turn', open({ lastActivityAt: ago(5), events: [{ kind: 'start', at: ago(12) }, escalated('spec-undelivered', 5)] }), null, FREE, 'stopped', 'stopped: needs the lead (spec-undelivered)', null],
  ['the rework never started a turn', open({ reworkRound: 2, events: [{ kind: 'done', at: ago(60) }, { kind: 'reject', at: ago(12) }, escalated('redirect-undelivered', 5)] }), null, FREE, 'stopped', 'stopped: needs the lead (redirect-undelivered)', null],
  ['assigned again after the spec was lost', open({ events: [escalated('spec-undelivered', 5), { kind: 'assign', at: ago(4) }] }), null, FREE, 'working', 'working', null],
  ['assigned again after the rework was lost', open({ reworkRound: 2, events: [escalated('redirect-undelivered', 5), { kind: 'assign', at: ago(4) }] }), null, FREE, 'rework', 'rework, round 2', null],
  ['taken over after the spec was lost', open({ events: [escalated('spec-undelivered', 5), { kind: 'takeover', at: ago(4) }] }), null, FREE, 'working', 'working', null],
  ['sent back after a stop', open({ reworkRound: 1, events: [escalated('verify: suite', 5), { kind: 'reject', at: ago(4) }] }), null, FREE, 'rework', 'rework, round 1', null],
  ['a box retry waits on the runner', suite({ runnerPid: undefined, boxRetry: { attempts: 1, run: { state: 'queued', since: ago(2) } } }), null, FREE, 'suite-wait', 'checking: waiting for the suite (2m)', ago(2)],
  ['a box retry runs', suite({ runnerPid: undefined, boxRetry: { attempts: 1, run: { state: 'running', since: ago(2) } } }), null, FREE, 'checking', 'checking: suite running (11m)', ago(11)],
  ['the app died in the run on master', done({ mergeWaiting: 'merging' }), hold('unverified', { text: 'merge unverified: Clodex stopped' }), FREE, 'merge-unverified', 'merge not verified: Clodex stopped', null],
  ['running again after a stop', suite({ events: [escalated('verify: suite', 20), { kind: 'retry', at: ago(12) }] }), null, FREE, 'checking', 'checking: suite running (11m)', ago(11)],
  ['a held check restarted without an event', suite({ events: [escalated('verify: artifact', 20)] }), null, FREE, 'checking', 'checking: suite running (11m)', ago(11)],
  ['closed out', done({ closedOut: true, mergeWaiting: 'merging' }), null, FREE, 'done', 'done', null],
];

for (const [name, t, mark, lock, code, text, since] of TABLE) {
  test(`ticketStep: ${name} reads "${text}"`, () => {
    assert.deepStrictEqual(ticketStep(t, mark, lock, NOW), { code, text, since });
  });
}

test('ticketStep says nothing about a ticket no seat has started or that was cancelled', () => {
  const rows = [open({ parked: true }), open({ assignee: null }), open({ undeliveredAt: 5 }), open({ role: undefined, startedAt: null }), { id: 't1', state: 'cancelled' }];
  assert.deepStrictEqual(rows.map((t) => ticketStep(t, null, FREE, NOW)), [null, null, null, null, null]);
});

test('stepText ages only a step that carries a start', () => {
  assert.strictEqual(stepText({ code: 'suite-wait', text: 'checking: waiting for the suite, 2 runs ahead (11m)', since: ago(11) }, NOW + 180000), 'checking: waiting for the suite, 2 runs ahead (14m)');
  assert.strictEqual(stepText({ code: 'stopped', text: 'stopped: needs the lead (verify: suite)', since: null }, NOW), 'stopped: needs the lead (verify: suite)');
});

test('stepHold keeps the state of the ticket\'s own merge and the words of its mark', () => {
  const own = { ref: 'master', state: 'unverified', cause: 'run cut short', live: false, since: 7, merges: [{ ticket: 't1', teamRoot: '/r' }] };
  const at = (t, holds) => stepHold(t, holds, '/r', mergeMark(t, holds, '/r'));
  assert.deepStrictEqual(at({ id: 't1', mergeError: 'unverified' }, [own]), { state: 'unverified', ref: 'master', since: 7, text: 'merge unverified: run cut short' });
  assert.strictEqual(at({ id: 't2' }, [own]), null);
});

test('readSuiteLock reads the holder and the places the suite lock itself records', () => {
  const root = mkTmpRoot('clodex-ticket-step-');
  const lock = path.join(root, '.test-digest.lock');
  const run = (pid, merge = false) => createSuiteLock({
    lock, root, waitMs: 60000, holderMs: 60000, merge, pid, kill: () => true, identity: () => '', note: () => {}, fail: (m) => { throw new Error(m); },
  });
  const alive = () => true;
  assert.deepStrictEqual(readSuiteLock(root, { fs, isAlive: alive }), { holder: null, queue: [] });
  assert.strictEqual(run(101).step(), true, 'ENTER: the first run takes the lock');
  assert.deepStrictEqual([run(102).step(), run(103).step(), run(104, true).step()], [false, false, false], 'ENTER: the others wait');
  const got = readSuiteLock(root, { fs, isAlive: alive });
  assert.deepStrictEqual([got.holder.pid, got.queue], [101, [104, 102, 103]], 'a merge goes ahead of the checks');
  assert.ok(Math.abs(got.holder.since - Date.now()) < 60000);
  assert.deepStrictEqual(readSuiteLock(root, { fs, isAlive: (pid) => pid === 103 }), { holder: null, queue: [103] });
  const blind = { ...fs, readdirSync: () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); } };
  assert.strictEqual(readSuiteLock(root, { fs: blind, isAlive: alive }).queue, null);
});
