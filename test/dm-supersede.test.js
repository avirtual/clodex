'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { mkPark } = require('./lib/session-fixtures');
const { drainPending } = require('../pending-store');
const { heartbeatKey } = require('../scripts/clodex-ctl-admin');

const KEY_A = heartbeatKey(1, '2026-12-06T01:00:00.000Z');
const KEY_B = heartbeatKey(2, '2026-12-06T01:05:00.000Z');

function seatFixture() {
  const { m, PENDING_DIR, injected } = mkPark({ getPeerManager: () => null });
  m.sessions.set('seat', { name: 'seat', agentType: 'claude', activityState: 'idle', activityTs: Date.now() });
  const beat = (key, elapsed, authed = true) => m._onIncoming('seat', {
    type: 'dm', from: 'ctl-admin', delivery: 'passive', supersede: key,
    body: `[run 1 deploy ios] still running — ${elapsed}; last: x`,
  }, authed);
  const parked = () => drainPending(PENDING_DIR, 'seat', 't');
  return { m, injected, beat, parked };
}

test('heartbeatKey: the run seq and its start, filename-safe; null without a start', () => {
  assert.strictEqual(KEY_A, 'heartbeat.1.1796518800000');
  assert.strictEqual(heartbeatKey(1, undefined), null);
});

test('two undelivered heartbeats of one run leave one, the newer', () => {
  const f = seatFixture();
  f.beat(KEY_A, '5m 0s');
  f.beat(KEY_A, '10m 0s');
  assert.deepStrictEqual(f.parked(), ['[agent:from ctl-admin] [run 1 deploy ios] still running — 10m 0s; last: x (no reply path)']);
  assert.deepStrictEqual(f.injected, []);
});

test('an unauthenticated sender collapses its own heartbeats the same way', () => {
  const f = seatFixture();
  f.beat(KEY_A, '5m 0s', false);
  f.beat(KEY_A, '10m 0s', false);
  assert.deepStrictEqual(f.parked(), ['[agent:from ext:ctl-admin] [run 1 deploy ios] still running — 10m 0s; last: x (no reply path)']);
});

test('a heartbeat then the result leaves only the result, delivered', () => {
  const f = seatFixture();
  f.beat(KEY_A, '5m 0s');
  f.m._onIncoming('seat', { type: 'dm', from: 'ctl-admin', supersede: KEY_A, body: '[run 1 deploy ios] exit 0 (ok)' }, true);
  assert.deepStrictEqual(f.parked(), []);
  assert.deepStrictEqual(f.injected, ['[agent:from ctl-admin] [run 1 deploy ios] exit 0 (ok) (no reply path)']);
});

test('heartbeats of two runs each keep their own', () => {
  const f = seatFixture();
  f.beat(KEY_A, '5m 0s');
  f.beat(KEY_B, '6m 0s');
  f.beat(KEY_A, '10m 0s');
  assert.deepStrictEqual(f.parked(), [
    '[agent:from ctl-admin] [run 1 deploy ios] still running — 6m 0s; last: x (no reply path)',
    '[agent:from ctl-admin] [run 1 deploy ios] still running — 10m 0s; last: x (no reply path)',
  ]);
});

test('a progress line with no key is never collapsed', () => {
  const f = seatFixture();
  const progress = (body) => f.m._onIncoming('seat', { type: 'dm', from: 'ctl-admin', delivery: 'passive', body }, true);
  progress('[run 1 deploy ios] → a …');
  f.beat(KEY_A, '5m 0s');
  progress('[run 1 deploy ios] a ok');
  f.beat(KEY_A, '10m 0s');
  assert.deepStrictEqual(f.parked(), [
    '[agent:from ctl-admin] [run 1 deploy ios] → a … (no reply path)',
    '[agent:from ctl-admin] [run 1 deploy ios] a ok (no reply path)',
    '[agent:from ctl-admin] [run 1 deploy ios] still running — 10m 0s; last: x (no reply path)',
  ]);
});

test('a key from another sender, or one that is not filename-safe, collapses nothing', () => {
  const f = seatFixture();
  f.beat(KEY_A, '5m 0s');
  f.m._onIncoming('seat', { type: 'dm', from: 'other', delivery: 'passive', supersede: KEY_A, body: 'mine' }, true);
  f.m._onIncoming('seat', { type: 'dm', from: 'ctl-admin', delivery: 'passive', supersede: '../x', body: 'odd' }, true);
  f.m._onIncoming('seat', { type: 'dm', from: 'ctl-admin', delivery: 'passive', supersede: '../x', body: 'odd 2' }, true);
  assert.deepStrictEqual(f.parked(), [
    '[agent:from ctl-admin] [run 1 deploy ios] still running — 5m 0s; last: x (no reply path)',
    '[agent:from other] mine (no reply path)',
    '[agent:from ctl-admin] odd (no reply path)',
    '[agent:from ctl-admin] odd 2 (no reply path)',
  ]);
});
