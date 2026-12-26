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
const WAITS = { holder: { pid: 9, since: NOW - 240000 }, queue: [60, 70], merge: { pid: 60, since: NOW - 120000 } };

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
  ['accepted, in the merge queue', done({ mergeWaiting: 'queued', reviewedAt: ago(12) }), null, FREE, 'merge-queued', 'accepted: merge queued (12m)', ago(12)],
  ['the merge waits for the lock', done({ mergeWaiting: 'suite-in-flight', reviewedAt: ago(12), lastActivityAt: ago(0) }), null, FREE, 'merge-queued', 'accepted: waiting for the suite lock (12m)', ago(12)],
  ['its would-be merge is tested', done({ mergeWaiting: 'testing-candidate', lastActivityAt: ago(4) }), null, FREE, 'merge-testing', 'accepted: testing its merge (4m)', ago(4)],
  ['its would-be merge waits for a restarting runner', done({ mergeWaiting: 'testing-candidate', mergeRetry: { attempts: 1, of: 6, since: ago(3), code: 'runner-restart' } }), null, FREE, 'merge-testing', 'accepted: runner restarting, retry 2 of 6 (3m)', ago(3)],
  ['the landed merge waits for a busy runner', done({ mergeWaiting: 'merging', mergeRetry: { attempts: 0, of: 6, since: ago(7), code: 'queue-budget' } }), hold('verifying'), FREE, 'merge-verifying', 'merged: runner busy, retry 1 of 6 (7m)', ago(7)],
  ['the merge has its claim', done({ mergeWaiting: 'queued' }), hold('claimed'), FREE, 'merging', 'accepted: merging (6m)', ago(6)],
  ['another merge holds the branch', done({ mergeWaiting: 'trunk-held', mergeWaitingHold: { ref: 'refs/heads/master', ticket: 't123', since: ago(48) }, lastActivityAt: ago(1) }), hold(null), FREE, 'merge-held', "accepted: waiting on t123's unverified merge (48m)", ago(48)],
  ['another merge on the branch is still being verified', done({ mergeWaiting: 'trunk-held', mergeWaitingHold: { ref: 'refs/heads/master', ticket: 't123', live: true, since: ago(3) }, lastActivityAt: ago(1) }), null, FREE, 'merge-held', "accepted: waiting on t123's merge, which is being verified (3m)", ago(3)],
  ['a merge of another team holds it', done({ team: 'a', mergeWaiting: 'trunk-held', mergeWaitingHold: { ref: 'refs/heads/master', ticket: 't9', team: 'b', since: ago(3) } }), null, FREE, 'merge-held', "accepted: waiting on t9 of team b's unverified merge (3m)", ago(3)],
  ['a merge of no ticket holds it', done({ mergeWaiting: 'trunk-held', mergeWaitingHold: { ref: 'refs/heads/master', ticket: null, since: ago(3) } }), null, FREE, 'merge-held', 'accepted: waiting on an unverified merge on master (3m)', ago(3)],
  ['merged, the suite runs on it', done({ mergeWaiting: 'merging', mergeWaitingSha: 'abc' }), hold('claimed'), FREE, 'merge-verifying', 'merged: verifying on master (3m)', ago(3)],
  ['verified again by the lead', done({ mergeError: 'unverified' }), hold('verifying'), FREE, 'merge-verifying', 'merged: verifying on master (6m)', ago(6)],
  ['the merge was not verified', done({ mergeError: 'unverified', events: [escalated('merge: unverified', 5)] }), hold('unverified', { text: 'merge unverified: run cut short' }), FREE, 'merge-unverified', 'merge not verified: run cut short (6m)', ago(6)],
  ['the loop gave up, delivered', done({ events: [{ kind: 'done', at: ago(60) }, escalated('verify: suite', 5), { kind: 'nudge', at: ago(1) }] }), null, FREE, 'stopped', 'stopped: needs the lead (verify: suite) (5m)', ago(5)],
  ['the loop gave up with the phase left behind', suite({ loopStep: undefined, events: [escalated('verify: suite', 5)] }), null, FREE, 'stopped', 'stopped: needs the lead (verify: suite) (5m)', ago(5)],
  ['held for the hand', done({ loopStep: 'verify', verifyHold: { step: 'verify: artifact', at: ago(7) } }), null, FREE, 'stopped', 'stopped: needs the lead (verify: artifact) (7m)', ago(7)],
  ['the merge broke the suite', done({ mergeError: 'suite', events: [escalated('merge: suite', 5)] }), null, FREE, 'stopped', 'stopped: needs the lead (merge: suite) (5m)', ago(5)],
  ['the spec never started a turn', open({ lastActivityAt: ago(5), events: [{ kind: 'start', at: ago(12) }, escalated('spec-undelivered', 5)] }), null, FREE, 'stopped', 'stopped: needs the lead (spec-undelivered) (5m)', ago(5)],
  ['the rework never started a turn', open({ reworkRound: 2, events: [{ kind: 'done', at: ago(60) }, { kind: 'reject', at: ago(12) }, escalated('redirect-undelivered', 5)] }), null, FREE, 'stopped', 'stopped: needs the lead (redirect-undelivered) (5m)', ago(5)],
  ['assigned again after the spec was lost', open({ events: [escalated('spec-undelivered', 5), { kind: 'assign', at: ago(4) }] }), null, FREE, 'working', 'working', null],
  ['assigned again after the rework was lost', open({ reworkRound: 2, events: [escalated('redirect-undelivered', 5), { kind: 'assign', at: ago(4) }] }), null, FREE, 'rework', 'rework, round 2', null],
  ['taken over after the spec was lost', open({ events: [escalated('spec-undelivered', 5), { kind: 'takeover', at: ago(4) }] }), null, FREE, 'working', 'working', null],
  ['sent back after a stop', open({ reworkRound: 1, events: [escalated('verify: suite', 5), { kind: 'reject', at: ago(4) }] }), null, FREE, 'rework', 'rework, round 1', null],
  ['a box retry waits on the runner', suite({ runnerPid: undefined, boxRetry: { attempts: 1, run: { state: 'queued', since: ago(2) } } }), null, FREE, 'suite-wait', 'checking: waiting for the suite (2m)', ago(2)],
  ['a box retry runs', suite({ runnerPid: undefined, boxRetry: { attempts: 1, run: { state: 'running', since: ago(2) } } }), null, FREE, 'checking', 'checking: suite running (11m)', ago(11)],
  ['the app died in the run on master', done({ mergeWaiting: 'merging' }), hold('unverified', { text: 'merge unverified: Clodex stopped' }), FREE, 'merge-unverified', 'merge not verified: Clodex stopped (6m)', ago(6)],
  ['running again after a stop', suite({ events: [escalated('verify: suite', 20), { kind: 'retry', at: ago(12) }] }), null, FREE, 'checking', 'checking: suite running (11m)', ago(11)],
  ['a held check restarted without an event', suite({ events: [escalated('verify: artifact', 20)] }), null, FREE, 'checking', 'checking: suite running (11m)', ago(11)],
  ['closed out', done({ closedOut: true, mergeWaiting: 'merging', mergedAt: ago(3) }), null, FREE, 'done', 'done', null],
  ['a merge queued again by a retry', done({ mergeWaiting: 'queued', reviewedAt: ago(50), events: [{ kind: 'retry', at: ago(8) }, { kind: 'nudge', at: ago(1) }], lastActivityAt: ago(0) }), null, FREE, 'merge-queued', 'accepted: merge queued (8m)', ago(8)],
  ['a review newer than the last retry', done({ mergeWaiting: 'queued', reviewedAt: ago(12), events: [{ kind: 'retry', at: ago(50) }] }), null, FREE, 'merge-queued', 'accepted: merge queued (12m)', ago(12)],
  ['behind the merge of another ticket', done({ mergeWaiting: 'queued', mergeWaitingHold: { ref: null, ticket: 't2', team: null }, reviewedAt: ago(12), lastActivityAt: ago(1) }), null, FREE, 'merge-queued', "accepted: waiting on t2's merge (12m)", ago(12)],
  ['its merge test queues for the lock', done({ mergeWaiting: 'testing-candidate', lastActivityAt: ago(9) }), null, WAITS, 'merge-testing', 'accepted: waiting for the suite lock (2m)', ago(2)],
  ['the test of a pair queues for the lock', done({ mergeWaiting: 'testing-candidate', mergeCandidate: { batch: { tickets: ['t2', 't1'] } }, lastActivityAt: ago(9) }), null, WAITS, 'merge-testing', 'accepted: waiting for the suite lock (2m)', ago(2)],
  ['its merge test runs while checks queue', done({ mergeWaiting: 'testing-candidate', lastActivityAt: ago(9) }), null, { holder: { pid: 50, since: ago(4) }, queue: [60], merge: null }, 'merge-testing', 'accepted: testing its merge (9m)', ago(9)],
  ['its merge test asks the runner again', done({ mergeWaiting: 'testing-candidate', mergeRetry: { attempts: 1, of: 6, since: ago(3), code: 'queue-budget' } }), null, WAITS, 'merge-testing', 'accepted: runner busy, retry 2 of 6 (3m)', ago(3)],
  ['a held check with an escalation after it', done({ loopStep: 'verify', verifyHold: { step: 'verify: diff' }, events: [escalated('verify: diff', 5)] }), null, FREE, 'stopped', 'stopped: needs the lead (verify: diff) (5m)', ago(5)],
  ['merged and not closed out', done({ mergedAt: ago(3), events: [{ kind: 'done', at: ago(60) }, { kind: 'merged', at: ago(3) }] }), null, FREE, 'stopped', 'stopped: merged, close-out needs the lead (3m)', ago(3)],
  ['its close-out threw', done({ mergedAt: ago(3), events: [{ kind: 'merged', at: ago(3) }, escalated('accept: close-out', 2)] }), null, FREE, 'stopped', 'stopped: needs the lead (accept: close-out) (2m)', ago(2)],
  ['done again after an earlier merge', done({ closedAt: ago(2), mergedAt: ago(30) }), null, FREE, 'done', 'done', null],
  ['checked again after the merge its reject overtook', suite({ mergedAt: ago(3) }), null, FREE, 'checking', 'checking: suite running (11m)', ago(11)],
  ['reviewed again after the merge its reject overtook', done({ loopStep: 'review', reviewRound: 1, mergedAt: ago(2) }), null, FREE, 'review', 'in review, round 2 (3m)', ago(3)],
  ['a rework that was not sent', done({ verdict: 'REWORK', reviewedAt: ago(4), events: [{ kind: 'verdict', at: ago(4) }, escalated('rework not sent', 4)] }), null, FREE, 'stopped', 'stopped: needs the lead (rework not sent) (4m)', ago(4)],
  ['a REWORK about to be sent', done({ verdict: 'REWORK', reviewedAt: ago(4), events: [{ kind: 'verdict', at: ago(4) }] }), null, FREE, 'done', 'done', null],
];

for (const [name, t, mark, lock, code, text, since] of TABLE) {
  test(`ticketStep: ${name} reads "${text}"`, () => {
    assert.deepStrictEqual(ticketStep(t, mark, lock, NOW), { code, text, since });
  });
}

for (const [name, bad] of [['missing', undefined], ['null', null], ['not a number', NaN], ['a text', 'x']]) {
  test(`ticketStep: a start that is ${name} shows no age, whatever the step`, () => {
    const at = (over) => done({ closedAt: bad, lastActivityAt: bad, reviewedAt: bad, ...over });
    const phase = (over) => at({ loopStep: 'verify', verifyPhase: { phase: 'suite', since: bad }, ...over });
    const testing = (over) => at({ mergeWaiting: 'testing-candidate', ...over });
    const held = (over) => at({ mergeWaiting: 'trunk-held', mergeWaitingHold: { ref: 'refs/heads/master', ticket: 't2', since: bad, ...over } });
    const stop = { kind: 'escalated', step: 'review: spawn', at: bad };
    const own = (state, text = null) => ({ state, ref: 'master', since: bad, text });
    const waits = { holder: null, queue: [60], merge: { pid: 60, since: bad } };
    const rows = [
      [phase(), null, FREE, 'checking: suite running'],
      [phase({ runnerPid: 50 }), null, { holder: { pid: 9, since: 1 }, queue: [50] }, 'checking: waiting for the suite, 1 run ahead'],
      [phase({ boxRetry: { run: { state: 'queued', since: bad } } }), null, FREE, 'checking: waiting for the suite'],
      [at({ loopStep: 'verify' }), null, FREE, 'checking: waiting for the suite'],
      [at({ loopStep: 'verify', suiteAfterAccept: true }), null, FREE, 'checking: its review comes next'],
      [at({ loopStep: 'review' }), null, FREE, 'in review, round 1'],
      [at({ mergeWaiting: 'queued', events: [{ kind: 'retry', at: bad }] }), null, FREE, 'accepted: merge queued'],
      [at({ mergeWaiting: 'queued', mergeWaitingHold: { ticket: 't2' } }), null, FREE, "accepted: waiting on t2's merge"],
      [at({ mergeWaiting: 'suite-in-flight' }), null, FREE, 'accepted: waiting for the suite lock'],
      [testing(), null, waits, 'accepted: waiting for the suite lock'],
      [testing(), null, FREE, 'accepted: testing its merge'],
      [testing({ mergeCandidate: { batch: { tickets: ['t2', 't1'] } } }), null, FREE, 'accepted: tested together with t2'],
      [testing({ mergeRetry: { attempts: 0, of: 6, since: bad, code: 'queue-budget' } }), null, FREE, 'accepted: runner busy, retry 1 of 6'],
      [held(), null, FREE, "accepted: waiting on t2's unverified merge"],
      [held({ live: true }), null, FREE, "accepted: waiting on t2's merge, which is being verified"],
      [at({ mergeWaiting: 'queued' }), own('claimed'), FREE, 'accepted: merging'],
      [at({ mergeWaiting: 'merging' }), own('verifying'), FREE, 'merged: verifying on master'],
      [at({ mergeWaiting: 'merging', mergeRetry: { attempts: 0, of: 6, since: bad, code: 'queue-budget' } }), null, FREE, 'merged: runner busy, retry 1 of 6'],
      [at({ mergeError: 'unverified', mergeHold: { since: bad } }), own('unverified', 'merge unverified: run cut short'), FREE, 'merge not verified: run cut short'],
      [at({ loopStep: 'verify', verifyHold: { step: 'verify: diff', at: bad } }), null, FREE, 'stopped: needs the lead (verify: diff)'],
      [at({ events: [stop] }), null, FREE, 'stopped: needs the lead (review: spawn)'],
      [at({ mergeError: 'suite', events: [stop] }), null, FREE, 'stopped: needs the lead (merge: suite)'],
      [open({ events: [stop] }), null, FREE, 'stopped: needs the lead (review: spawn)'],
      [at({ mergedAt: bad }), null, FREE, 'done'],
    ];
    assert.deepStrictEqual(rows.map(([t, mark, lock]) => { const s = ticketStep(t, mark, lock, NOW); return [s.text, s.since]; }), rows.map((r) => [r[3], null]));
  });
}

test('ticketStep says nothing about a ticket no seat has started or that was cancelled', () => {
  const rows = [open({ parked: true }), open({ assignee: null }), open({ undeliveredAt: 5 }), open({ role: undefined, startedAt: null }), { id: 't1', state: 'cancelled' }];
  assert.deepStrictEqual(rows.map((t) => ticketStep(t, null, FREE, NOW)), [null, null, null, null, null]);
});

test('stepText ages only a step that carries a start', () => {
  assert.strictEqual(stepText({ code: 'suite-wait', text: 'checking: waiting for the suite, 2 runs ahead (11m)', since: ago(11) }, NOW + 180000), 'checking: waiting for the suite, 2 runs ahead (14m)');
  assert.strictEqual(stepText({ code: 'stopped', text: 'stopped: needs the lead (verify: suite)', since: null }, NOW), 'stopped: needs the lead (verify: suite)');
  assert.strictEqual(stepText({ code: 'stopped', text: 'stopped: needs the lead (review: spawn) (5m)', since: ago(5) }, NOW + 180000), 'stopped: needs the lead (review: spawn) (8m)');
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
  assert.deepStrictEqual(readSuiteLock(root, { fs, isAlive: alive }), { holder: null, queue: [], merge: null });
  assert.strictEqual(run(101).step(), true, 'ENTER: the first run takes the lock');
  assert.deepStrictEqual([run(102).step(), run(103).step(), run(104, true).step()], [false, false, false], 'ENTER: the others wait');
  const got = readSuiteLock(root, { fs, isAlive: alive });
  assert.deepStrictEqual([got.holder.pid, got.queue], [101, [104, 102, 103]], 'a merge goes ahead of the checks');
  assert.strictEqual(got.merge.pid, 104);
  assert.strictEqual(got.merge.since, fs.statSync(path.join(`${lock}.queue`, '0-000000003-104', 'pid')).mtimeMs, 'the wait starts when the merge joined the queue');
  assert.ok(Math.abs(got.holder.since - Date.now()) < 60000);
  assert.deepStrictEqual(readSuiteLock(root, { fs, isAlive: (pid) => pid === 103 }), { holder: null, queue: [103], merge: null });
  const blind = { ...fs, readdirSync: () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); } };
  assert.strictEqual(readSuiteLock(root, { fs: blind, isAlive: alive }).queue, null);
});
