'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { createHostHold } = require('../host-hold');
const { createIdleWaiter } = require('../restart-waiter');

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 28, 14, 0);

function mkHold(settings = {}) {
  const clock = { t: T0 };
  const timers = [];
  const releases = [];
  const store = { ...settings };
  const hold = createHostHold({
    now: () => clock.t,
    setTimer: (fn, ms) => { const h = { fn, at: clock.t + ms, live: true }; timers.push(h); return h; },
    clearTimer: (h) => { if (h) h.live = false; },
    getUiSettings: () => ({ get: () => ({ ...store }), set: (p) => Object.assign(store, p) }),
    onRelease: (reason) => releases.push(reason),
  });
  const advance = (ms) => {
    clock.t += ms;
    for (const h of timers) if (h.live && h.at <= clock.t) { h.live = false; h.fn(); }
  };
  const ev = (phase, requesters = ['avh-ride-lead']) => hold.onWaitEvent({ phase, requesters, armedAt: T0, blockers: [] });
  return { hold, clock, timers, releases, store, advance, ev };
}

test('t2496: armed holds, and held(dispatch, t1) answers true and is counted', () => {
  const h = mkHold();
  assert.strictEqual(h.hold.held('dispatch', 't1'), false, 'OPEN admits');
  h.ev('armed');
  assert.strictEqual(h.hold.active(), true);
  assert.strictEqual(h.hold.held('dispatch', 't1'), true);
  assert.deepStrictEqual(h.hold.state(), { phase: 'HOLDING', since: T0, freeAt: 0, requesters: ['avh-ride-lead'], counts: { dispatch: 1 } });
});

for (const [phase, upMs, freeAt] of [
  ['dropped', 30 * MIN, T0 + 60 * MIN],
  ['cancelled', 2 * MIN, T0 + 4 * MIN],
  ['requester-gone', 5 * MIN, T0 + 10 * MIN],
]) {
  test(`t2496: ending ${phase} reopens the host and calls onRelease once`, () => {
    const h = mkHold();
    h.ev('armed');
    h.advance(upMs);
    h.ev(phase);
    assert.deepStrictEqual(h.releases, [phase]);
    assert.strictEqual(h.hold.active(), false);
    assert.strictEqual(h.hold.held('dispatch', 't1'), false);
    assert.strictEqual(h.store.hostHoldFreeAt, freeAt);
    h.ev(phase);
    assert.deepStrictEqual(h.releases, [phase], 'a repeated ending releases nothing more');
  });
}

test('t2496: fired stays held, and reopens as relaunch-failed at 60 s', () => {
  const h = mkHold();
  h.ev('armed');
  h.advance(5 * MIN);
  h.ev('fired');
  assert.strictEqual(h.hold.state().phase, 'FIRING');
  assert.strictEqual(h.hold.held('dispatch', 't1'), true);
  h.advance(59_999);
  assert.deepStrictEqual(h.releases, [], 'still inside the grace');
  h.advance(1);
  assert.deepStrictEqual(h.releases, ['relaunch-failed']);
  assert.strictEqual(h.hold.state().phase, 'OPEN');
  assert.strictEqual(h.store.hostHoldFreeAt, T0 + 12 * MIN);
});

test('t2496: a hold up 30 min then dropped does not hold an armed 29 min later, and does hold one 31 min later', () => {
  const h = mkHold();
  h.ev('armed');
  h.advance(30 * MIN);
  h.ev('dropped');
  h.advance(29 * MIN);
  h.ev('armed');
  assert.strictEqual(h.hold.state().phase, 'UNHELD');
  assert.strictEqual(h.hold.held('dispatch', 't1'), false);
  h.ev('dropped');
  assert.strictEqual(h.hold.state().phase, 'OPEN');
  assert.deepStrictEqual(h.releases, ['dropped'], 'an unheld ending releases nothing');
  h.advance(2 * MIN);
  h.ev('armed');
  assert.strictEqual(h.hold.state().phase, 'HOLDING');
});

test('t2496: a 2-minute cancelled hold gives a 2-minute cooldown', () => {
  const h = mkHold();
  h.ev('armed');
  h.advance(2 * MIN);
  h.ev('cancelled');
  h.advance(2 * MIN - 1);
  h.ev('armed');
  assert.strictEqual(h.hold.state().phase, 'UNHELD');
  h.ev('cancelled');
  h.advance(1);
  h.ev('armed');
  assert.strictEqual(h.hold.state().phase, 'HOLDING');
});

test('t2496: a second armed leaves since alone', () => {
  const h = mkHold();
  h.ev('armed');
  h.advance(10 * MIN);
  h.ev('armed', ['clodex']);
  h.ev('waiting', ['avh-ride-lead', 'clodex']);
  assert.strictEqual(h.hold.state().since, T0);
  assert.deepStrictEqual(h.hold.state().requesters, ['avh-ride-lead', 'clodex']);
});

test('t2496: a fresh coordinator is OPEN whatever uiSettings holds, except that hostHoldFreeAt is honoured', () => {
  const stale = mkHold({ lastRebootAt: T0 - MIN, pendingRebootNotice: { name: 'x', at: T0 - MIN }, hostHoldPhase: 'HOLDING' });
  assert.strictEqual(stale.hold.active(), false);
  assert.strictEqual(stale.hold.state().phase, 'OPEN');
  stale.ev('armed');
  assert.strictEqual(stale.hold.state().phase, 'HOLDING');
  const cooling = mkHold({ hostHoldFreeAt: T0 + 3 * MIN });
  assert.strictEqual(cooling.hold.state().phase, 'OPEN');
  cooling.ev('armed');
  assert.strictEqual(cooling.hold.state().phase, 'UNHELD');
});

function mkWaiter(held) {
  const clock = { t: T0 };
  let pending = null;
  const notified = [];
  const w = createIdleWaiter({
    getSessions: () => [{ name: 'busy', agentType: 'claude', activityState: 'thinking' }],
    now: () => clock.t,
    setTimer: (fn) => { pending = fn; return 1; },
    clearTimer: () => { pending = null; },
    restart: () => {},
    notify: (asked) => notified.push(asked),
    lastInputAt: () => 0,
    held,
  });
  const runTo = (ms) => {
    while (pending && clock.t - T0 < ms) { clock.t += 60_000; const fn = pending; pending = null; fn(); }
  };
  return { w, clock, notified, runTo };
}

test('t2496: a held wait gives up at 45 minutes, not 30', () => {
  const f = mkWaiter(() => true);
  f.w.arm({ requester: 'avh-ride-lead' });
  f.runTo(44 * MIN);
  assert.strictEqual(f.w.isArmed(), true, 'still waiting at 44m');
  f.runTo(45 * MIN);
  assert.strictEqual(f.w.isArmed(), false);
  assert.deepStrictEqual(f.notified, [['avh-ride-lead']]);
  assert.strictEqual(f.clock.t - T0, 45 * MIN);
});

test('t2496: an unheld wait still gives up at 30 minutes', () => {
  const f = mkWaiter(() => false);
  f.w.arm({ requester: 'avh-ride-lead' });
  f.runTo(45 * MIN);
  assert.strictEqual(f.clock.t - T0, 30 * MIN);
  assert.deepStrictEqual(f.notified, [['avh-ride-lead']]);
});

test('t2496: over the real uiSettings store, a hold up 30 min then dropped leaves an armed 29 min later UNHELD', () => {
  const path = require('path');
  const fs = require('fs');
  const { initStores } = require('../stores');
  const { mkTmpRoot } = require('./lib/tmp-roots');
  const userData = mkTmpRoot('host-hold-ud-');
  const registryDir = mkTmpRoot('host-hold-reg-');
  try {
    const stores = initStores(userData, { log: console, registryDir,
      resourcesDir: path.join(registryDir, '__no_seed__'),
      skillsResourcesDir: path.join(registryDir, '__no_seed_skills__'),
      envDefaultsFile: path.join(registryDir, '__no_env_defaults__.json') });
    const clock = { t: T0 };
    const hold = createHostHold({
      now: () => clock.t,
      setTimer: () => ({}),
      clearTimer: () => {},
      getUiSettings: () => stores.uiSettings,
      onRelease: () => {},
    });
    const ev = (phase) => hold.onWaitEvent({ phase, requesters: ['avh-ride-lead'], armedAt: clock.t, blockers: [] });
    ev('armed');
    clock.t += 30 * MIN;
    ev('dropped');
    assert.strictEqual(stores.uiSettings.get().hostHoldFreeAt, T0 + 60 * MIN);
    clock.t += 29 * MIN;
    ev('armed');
    assert.strictEqual(hold.state().phase, 'UNHELD');
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(registryDir, { recursive: true, force: true });
  }
});
