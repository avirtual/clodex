// Run: node --test
// Covers remind-scheduler.js — the durable-schedule engine: single nearest-fire
// timer arming, one-shot vs recurring firing, missed-fire coalescing at start(),
// the ~24.8-day setTimeout clamp hop, fireCompactFor, and cancel/list. Driven by
// a fake clock + fake timers (no real setTimeout) over the REAL reminders store
// on a temp userData dir.
const { test } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { initStores } = require('../stores');
const { createRemindScheduler, MAX_TIMER_MS, reminderText, reminderLibraryKinds } = require('../remind-scheduler');
const { mkTmpRoot } = require('./lib/tmp-roots');

// Fake clock + timer wheel. `now` is a mutable epoch; setTimer records a due
// time; advance() walks time forward firing due callbacks in order (a callback
// may arm new timers, which the loop then picks up — exercises re-arm/hop).
function fakeClock(startMs) {
  let cur = startMs;
  let seq = 0;
  const timers = new Map(); // handle -> { at, fn }
  return {
    now: () => cur,
    setTimer: (fn, delay) => { const h = ++seq; timers.set(h, { at: cur + delay, fn }); return h; },
    clearTimer: (h) => { timers.delete(h); },
    // Advance to cur+ms, firing every timer whose due time is reached, in order.
    advance(ms) {
      const target = cur + ms;
      for (let n = 0; n < 500; n++) {
        let next = null;
        for (const [h, t] of timers) {
          if (t.at <= target && (next === null || t.at < next.t.at)) next = { h, t };
        }
        if (!next) break;
        timers.delete(next.h);
        cur = next.t.at;
        next.t.fn();
      }
      cur = target;
    },
    set(ms) { cur = ms; },
    step() {
      let next = null;
      for (const [h, t] of timers) if (next === null || t.at < next.t.at) next = { h, t };
      if (!next) return false;
      timers.delete(next.h);
      cur = next.t.at;
      next.t.fn();
      return true;
    },
    pending: () => timers.size,
  };
}

// A scheduler over a fresh temp store + fake clock, plus a deliver spy.
function freshEngine(startMs) {
  const userData = mkTmpRoot('remsched-ud-');
  const registryDir = mkTmpRoot('remsched-reg-');
  const stores = initStores(userData, { log: console, registryDir });
  const clock = fakeClock(startMs);
  const fires = []; // { agent, id, spec, body }
  const deliver = (agent, id, spec, body) => fires.push({ agent, id, spec, body });
  const scheduler = createRemindScheduler({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    store: stores.reminders, deliver,
  });
  return {
    scheduler, clock, fires, store: stores.reminders, userData,
    cleanup() {
      scheduler.stop();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(registryDir, { recursive: true, force: true });
    },
  };
}

const T0 = 1_700_000_000_000; // arbitrary fixed epoch
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

test('add: one-shot `in` fires once at its time, then is gone', () => {
  const { scheduler, clock, fires, store, cleanup } = freshEngine(T0);
  try {
    const r = scheduler.add('t1', 'in 30m', 'ping');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(store.list().length, 1);
    clock.advance(29 * MIN); // not yet
    assert.strictEqual(fires.length, 0);
    clock.advance(2 * MIN);  // crosses 30m
    assert.deepStrictEqual(fires, [{ agent: 't1', id: r.record.id, spec: 'in 30m', body: 'ping' }]);
    assert.strictEqual(store.list().length, 0); // one-shot removed
    clock.advance(HOUR);
    assert.strictEqual(fires.length, 1); // never fires again
  } finally { cleanup(); }
});

test('add: recurring `every` re-fires each interval and persists forward', () => {
  const { scheduler, clock, fires, store, cleanup } = freshEngine(T0);
  try {
    const r = scheduler.add('t1', 'every 30m', 'tick');
    clock.advance(30 * MIN);
    clock.advance(30 * MIN);
    clock.advance(30 * MIN);
    assert.strictEqual(fires.length, 3);
    assert.strictEqual(store.list().length, 1); // still scheduled
    const rec = store.get(r.record.id);
    assert.strictEqual(rec.nextFireAt, T0 + 4 * 30 * MIN); // recomputed forward
    assert.strictEqual(rec.lastFiredAt, T0 + 3 * 30 * MIN);
  } finally { cleanup(); }
});

test('nearest-fire ordering: two schedules fire in time order off one timer', () => {
  const { scheduler, clock, fires, cleanup } = freshEngine(T0);
  try {
    scheduler.add('t1', 'in 2h', 'late');
    scheduler.add('t1', 'in 30m', 'soon');
    clock.advance(90 * MIN);
    assert.deepStrictEqual(fires.map((f) => f.body), ['soon']); // only the nearer one
    clock.advance(90 * MIN);
    assert.deepStrictEqual(fires.map((f) => f.body), ['soon', 'late']);
  } finally { cleanup(); }
});

test('missed fires coalesce to ONE late fire at start(), recurring recomputes forward', () => {
  const { scheduler, clock, fires, store, cleanup } = freshEngine(T0);
  try {
    const r = scheduler.add('t1', 'every 30m', 'tick');
    // Simulate the app being DOWN for 5 hours: jump the clock past 10 intervals
    // WITHOUT advancing timers (no fires happened while down).
    clock.set(T0 + 5 * HOUR);
    scheduler.start();
    assert.strictEqual(fires.length, 1); // exactly one coalesced late fire, not 10
    const rec = store.get(r.record.id);
    assert.strictEqual(rec.nextFireAt, T0 + 5 * HOUR + 30 * MIN); // forward from now, no backlog
    // And it keeps ticking normally from there.
    clock.advance(30 * MIN);
    assert.strictEqual(fires.length, 2);
  } finally { cleanup(); }
});

test('missed one-shot fires once at start() and is removed', () => {
  const { scheduler, clock, fires, store, cleanup } = freshEngine(T0);
  try {
    scheduler.add('t1', 'in 30m', 'once');
    clock.set(T0 + 3 * HOUR); // way past, app was down
    scheduler.start();
    assert.strictEqual(fires.length, 1);
    assert.strictEqual(store.list().length, 0);
  } finally { cleanup(); }
});

test('far-future schedule uses the 24.8-day clamp hop, not an immediate fire', () => {
  const { scheduler, clock, fires, cleanup } = freshEngine(T0);
  try {
    // 40 days out — beyond the ~24.85-day setTimeout clamp.
    const days40 = 40 * 24 * HOUR;
    scheduler.add('t1', `in ${40 * 24}h`, 'far');
    // Walk the max clamp once: must NOT fire (it's a bare re-arm hop).
    clock.advance(MAX_TIMER_MS);
    assert.strictEqual(fires.length, 0);
    // Advance the remainder to the real fire time.
    clock.advance(days40 - MAX_TIMER_MS + MIN);
    assert.deepStrictEqual(fires.map((f) => f.body), ['far']);
  } finally { cleanup(); }
});

test('add: past absolute `at` is rejected (never-fires guard)', () => {
  const { scheduler, cleanup } = freshEngine(T0);
  try {
    const past = new Date(T0 - HOUR).toISOString();
    const r = scheduler.add('t1', `at ${past}`, 'nope');
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /past/);
  } finally { cleanup(); }
});

test('add: a bad spec bounces with the parser error (loud)', () => {
  const { scheduler, cleanup } = freshEngine(T0);
  try {
    assert.strictEqual(scheduler.add('t1', 'every 10s', 'x').ok, false); // under 60s floor
    assert.strictEqual(scheduler.add('t1', 'nonsense', 'x').ok, false);
    // management verbs aren't schedules
    assert.strictEqual(scheduler.add('t1', 'list', '').ok, false);
    assert.strictEqual(scheduler.add('t1', 'cancel ab12', '').ok, false);
  } finally { cleanup(); }
});

test('cancel: removes an own schedule (silent), bounces unknown / other-agent id', () => {
  const { scheduler, clock, fires, cleanup } = freshEngine(T0);
  try {
    const r = scheduler.add('t1', 'in 30m', 'x');
    assert.strictEqual(scheduler.cancel('t1', 'nope'), false); // unknown
    assert.strictEqual(scheduler.cancel('t2', r.record.id), false); // not t2's to cancel
    assert.strictEqual(scheduler.cancel('t1', r.record.id), true); // own -> silent success
    clock.advance(HOUR);
    assert.strictEqual(fires.length, 0); // cancelled before firing
  } finally { cleanup(); }
});

test('listForAgent: returns only the agent\'s schedules, verbatim spec', () => {
  const { scheduler, cleanup } = freshEngine(T0);
  try {
    scheduler.add('t1', 'every 30m', 'a');
    scheduler.add('t1', 'in 1h', 'b');
    scheduler.add('t2', 'in 2h', 'c');
    const mine = scheduler.listForAgent('t1');
    assert.deepStrictEqual(mine.map((r) => r.spec).sort(), ['every 30m', 'in 1h']);
    assert.deepStrictEqual(scheduler.listForAgent('t2').map((r) => r.spec), ['in 2h']);
  } finally { cleanup(); }
});

test('on compact: no timer fire; fireCompactFor delivers and persists (recurring event)', () => {
  const { scheduler, clock, fires, store, cleanup } = freshEngine(T0);
  try {
    const r = scheduler.add('t1', 'on compact', 'reassess the plan');
    assert.strictEqual(store.get(r.record.id).nextFireAt, null); // no timer
    clock.advance(10 * HOUR);
    assert.strictEqual(fires.length, 0); // never timer-fires
    // Two compacts → two deliveries; the schedule persists (standing trigger).
    assert.strictEqual(scheduler.fireCompactFor('t1'), 1);
    assert.strictEqual(scheduler.fireCompactFor('t1'), 1);
    assert.strictEqual(fires.length, 2);
    assert.deepStrictEqual(fires[0], { agent: 't1', id: r.record.id, spec: 'on compact', body: 'reassess the plan' });
    assert.strictEqual(store.list().length, 1); // still there
    // Only the requesting agent's oncompact fires.
    assert.strictEqual(scheduler.fireCompactFor('t2'), 0);
    assert.strictEqual(fires.length, 2);
  } finally { cleanup(); }
});

test('on context: fires once when crossed, stays latched above, re-arms below, fires again on the next climb', () => {
  const { scheduler, clock, fires, store, cleanup } = freshEngine(T0);
  try {
    const r = scheduler.add('t1', 'on context 150k', 'compact now');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(store.get(r.record.id).nextFireAt, null);
    clock.advance(10 * HOUR);
    assert.strictEqual(fires.length, 0);
    assert.strictEqual(scheduler.fireContextFor('t1', { tok: 149999, pct: 70 }), 0);
    assert.strictEqual(fires.length, 0);
    assert.strictEqual(scheduler.fireContextFor('t2', { tok: 999999, pct: 99 }), 0);
    assert.strictEqual(scheduler.fireContextFor('t1', { tok: 150000, pct: 75 }), 1);
    assert.deepStrictEqual(fires, [{ agent: 't1', id: r.record.id, spec: 'on context 150k', body: 'compact now' }]);
    assert.strictEqual(store.get(r.record.id).armed, false);
    assert.strictEqual(store.get(r.record.id).lastFiredAt, T0 + 10 * HOUR);
    assert.strictEqual(scheduler.fireContextFor('t1', { tok: 160000, pct: 80 }), 0);
    assert.strictEqual(fires.length, 1);
    assert.strictEqual(scheduler.fireContextFor('t1', { tok: 20000, pct: 10 }), 0);
    assert.strictEqual(store.get(r.record.id).armed, true);
    assert.strictEqual(fires.length, 1);
    assert.strictEqual(scheduler.fireContextFor('t1', { tok: 151000, pct: 76 }), 1);
    assert.strictEqual(fires.length, 2);
    assert.strictEqual(store.get(r.record.id).armed, false);
  } finally { cleanup(); }
});

test('on context: fireNow delivers and keeps the record, armed state untouched', () => {
  const { scheduler, fires, store, cleanup } = freshEngine(T0);
  try {
    const r = scheduler.add('t1', 'on context 150k', 'compact now');
    assert.deepStrictEqual(scheduler.fireNow('t1', r.record.id), { ok: true, kept: true });
    assert.strictEqual(fires.length, 1);
    assert.strictEqual('armed' in store.get(r.record.id), false);
    scheduler.fireContextFor('t1', { tok: 150000, pct: 75 });
    assert.deepStrictEqual(scheduler.fireNow('t1', r.record.id), { ok: true, kept: true });
    assert.strictEqual(fires.length, 3);
    assert.strictEqual(store.get(r.record.id).armed, false);
  } finally { cleanup(); }
});

test('add: an identical (agent, kind, spec, body) is a duplicate, spec compared case- and whitespace-insensitively', () => {
  const { scheduler, store, cleanup } = freshEngine(T0);
  try {
    const first = scheduler.add('t1', 'on context 150k', '[agent:context clear]');
    const again = scheduler.add('t1', '  On   Context 150K ', '[agent:context clear]');
    assert.deepStrictEqual({ ok: again.ok, id: again.id, duplicate: again.duplicate }, { ok: true, id: first.record.id, duplicate: true });
    assert.strictEqual(store.list().length, 1);
    const other = scheduler.add('t1', 'on context 150k', '[agent:context compact]');
    assert.strictEqual(other.ok, true);
    assert.strictEqual(other.duplicate, undefined);
    assert.strictEqual(store.list().length, 2);
    assert.strictEqual(scheduler.add('t2', 'on context 150k', '[agent:context clear]').duplicate, undefined);
    assert.strictEqual(store.list().length, 3);
  } finally { cleanup(); }
});

test('add: a timed row stamped by an earlier seat of the name is not a duplicate; an event-kind row still is', () => {
  const { scheduler, store, cleanup } = freshEngine(T0);
  try {
    const old = scheduler.add('t1', 'every 30m', 'x', { born: 1000 });
    const fresh = scheduler.add('t1', 'every 30m', 'x', { born: 2000 });
    assert.strictEqual(fresh.ok, true);
    assert.strictEqual(fresh.duplicate, undefined);
    assert.notStrictEqual(fresh.record.id, old.record.id);
    assert.strictEqual(store.list().length, 2);
    const ctxOld = scheduler.add('t1', 'on context 150k', 'x', { born: 1000 });
    const ctxNew = scheduler.add('t1', 'on context 150k', 'x', { born: 2000 });
    assert.deepStrictEqual({ duplicate: ctxNew.duplicate, id: ctxNew.id }, { duplicate: true, id: ctxOld.record.id });
    assert.strictEqual(store.list().length, 3);
  } finally { cleanup(); }
});

test('add: an operator row and a seat row with the same spec and body are not duplicates of each other', () => {
  const { scheduler, store, cleanup } = freshEngine(T0);
  try {
    scheduler.add('t1', 'every 30m', 'x', { by: 'operator' });
    assert.strictEqual(scheduler.add('t1', 'every 30m', 'x').duplicate, undefined);
    assert.strictEqual(scheduler.add('t1', 'every 30m', 'x', { by: 'operator' }).duplicate, true);
    assert.strictEqual(store.list().length, 2);
  } finally { cleanup(); }
});

test('on context: a percent record is not crossed by a tok-only read, only by pct', () => {
  const { scheduler, fires, store, cleanup } = freshEngine(T0);
  try {
    const r = scheduler.add('t1', 'on context 80%', 'clear');
    assert.strictEqual(scheduler.fireContextFor('t1', { tok: 900000, pct: null }), 0);
    assert.strictEqual(scheduler.fireContextFor('t1', { tok: 900000, pct: 79 }), 0);
    assert.ok(store.get(r.record.id), 'ENTER: still armed below its pct');
    assert.strictEqual(scheduler.fireContextFor('t1', { tok: 1, pct: 80 }), 1);
    assert.strictEqual(fires.length, 1);
    assert.strictEqual(store.get(r.record.id).armed, false);
  } finally { cleanup(); }
});

test('on context: a tok record is not crossed by a pct-only read', () => {
  const { scheduler, fires, cleanup } = freshEngine(T0);
  try {
    scheduler.add('t1', 'on context 150k', 'x');
    assert.strictEqual(scheduler.fireContextFor('t1', { tok: null, pct: 100 }), 0);
    assert.strictEqual(fires.length, 0);
  } finally { cleanup(); }
});

test('start() coalesces missed + arms live, across a mix of schedule kinds', () => {
  const { scheduler, clock, fires, store, cleanup } = freshEngine(T0);
  try {
    scheduler.add('t1', 'every 1h', 'recur');   // will be missed
    scheduler.add('t1', 'in 90m', 'oneshot');   // will be missed
    scheduler.add('t1', 'on compact', 'evt');   // event, untouched by time
    scheduler.stop();
    clock.set(T0 + 10 * HOUR); // down for 10h
    scheduler.start();
    // recur fires once (coalesced), oneshot fires once; oncompact does not.
    assert.deepStrictEqual(fires.map((f) => f.body).sort(), ['oneshot', 'recur']);
    // oneshot gone, recur + oncompact remain.
    assert.strictEqual(store.list().length, 2);
    // recur keeps ticking forward from now.
    clock.advance(HOUR);
    assert.strictEqual(fires.filter((f) => f.body === 'recur').length, 2);
  } finally { cleanup(); }
});

test('renameAgent re-points one agent\'s schedules and leaves the timer alone', () => {
  const { scheduler, clock, store, cleanup } = freshEngine(1_000_000);
  try {
    scheduler.add('seat', 'in 1h', 'mine');
    scheduler.add('other', 'in 2h', 'not mine');
    scheduler.start();
    const armedBefore = clock.pending();

    assert.strictEqual(scheduler.renameAgent('seat', 'newseat'), 1, 'one schedule moved');
    assert.deepStrictEqual(scheduler.listForAgent('seat'), [], 'nothing answers to the old name');
    const moved = scheduler.listForAgent('newseat');
    assert.strictEqual(moved.length, 1, 'ENTER: the schedule is under the new name');
    assert.strictEqual(moved[0].body, 'mine');
    assert.strictEqual(moved[0].nextFireAt, 1_000_000 + 3600_000,
      'its fire time is untouched — only the agent changed');
    assert.deepStrictEqual(scheduler.listForAgent('other').map((r) => r.body), ['not mine']);
    assert.strictEqual(clock.pending(), armedBefore,
      'and no timer was re-armed: the nearest fire did not move');
    assert.deepStrictEqual(store.listForAgent('newseat').map((r) => r.body), ['mine'],
      'the DURABLE store carries it, not just the engine\'s view');
  } finally { cleanup(); }
});

test('renameAgent is a no-op for a missing agent, an empty name, or the same name', () => {
  const { scheduler, cleanup } = freshEngine(1_000_000);
  try {
    scheduler.add('seat', 'in 1h', 'mine');
    assert.strictEqual(scheduler.renameAgent('nobody', 'x'), 0);
    assert.strictEqual(scheduler.renameAgent('seat', 'seat'), 0, 'renaming to itself moves nothing');
    assert.strictEqual(scheduler.renameAgent('', 'x'), 0);
    assert.strictEqual(scheduler.renameAgent('seat', ''), 0);
    assert.deepStrictEqual(scheduler.listForAgent('seat').map((r) => r.body), ['mine'],
      'and the schedule is still where it was');
  } finally { cleanup(); }
});

test('add persists born and hands it to deliver; an unstamped row has no born key', () => {
  const userData = mkTmpRoot('remsched-ud-');
  const registryDir = mkTmpRoot('remsched-reg-');
  const stores = initStores(userData, { log: console, registryDir });
  const clock = fakeClock(T0);
  const seen = [];
  const scheduler = createRemindScheduler({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, store: stores.reminders,
    deliver: (agent, id, spec, body, by, born) => seen.push({ body, born }),
  });
  try {
    const stamped = scheduler.add('t1', 'in 30m', 'mine', { born: 4242 });
    const bare = scheduler.add('t1', 'in 40m', 'old');
    assert.deepStrictEqual(stores.reminders.get(stamped.record.id), {
      id: stamped.record.id, agent: 't1', kind: 'in', spec: 'in 30m', body: 'mine',
      nextFireAt: T0 + 30 * MIN, createdAt: stamped.record.createdAt, lastFiredAt: null, born: 4242,
    });
    assert.strictEqual('born' in stores.reminders.get(bare.record.id), false);
    clock.advance(HOUR);
    assert.deepStrictEqual(seen, [{ body: 'mine', born: 4242 }, { body: 'old', born: undefined }]);
  } finally {
    scheduler.stop();
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(registryDir, { recursive: true, force: true });
  }
});

test('a deliver that reports gone drops the row: fireCompactFor, a recurring timer fire and fireNow', () => {
  const userData = mkTmpRoot('remsched-ud-');
  const registryDir = mkTmpRoot('remsched-reg-');
  const stores = initStores(userData, { log: console, registryDir });
  const clock = fakeClock(T0);
  const delivered = [];
  const scheduler = createRemindScheduler({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, store: stores.reminders,
    deliver: (agent, id, spec, body) => { delivered.push(body); return agent === 'dead' ? 'gone' : 'delivered'; },
  });
  try {
    scheduler.add('dead', 'on compact', 'stale');
    scheduler.add('live', 'on compact', 'fresh');
    scheduler.add('dead', 'every 1h', 'tick');
    assert.strictEqual(scheduler.fireCompactFor('live'), 1);
    assert.strictEqual(scheduler.listForAgent('live').length, 1, 'ENTER: a delivered oncompact row survives');
    scheduler.fireCompactFor('dead');
    assert.deepStrictEqual(scheduler.listForAgent('dead').map((r) => r.body), ['tick']);
    clock.advance(HOUR);
    assert.deepStrictEqual(scheduler.listForAgent('dead'), []);
    assert.strictEqual(delivered.includes('tick'), true);
    stores.reminders.add({ agent: 'dead', kind: 'oncompact', spec: 'on compact', body: 'manual' });
    const again = scheduler.listForAgent('dead')[0];
    assert.deepStrictEqual(scheduler.fireNow('dead', again.id), { ok: true, kept: false });
  } finally {
    scheduler.stop();
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(registryDir, { recursive: true, force: true });
  }
});

test('removeForAgent drops only that agent\'s rows and re-arms the timer to the survivor', () => {
  const { scheduler, clock, store, fires, cleanup } = freshEngine(T0);
  try {
    scheduler.add('gone', 'in 30m', 'theirs');
    scheduler.add('gone', 'on compact', 'theirs too');
    scheduler.add('other', 'in 2h', 'kept');
    const armed = scheduler._timer;
    assert.strictEqual(scheduler.removeForAgent('gone'), 2);
    assert.deepStrictEqual(store.list().map((r) => r.body), ['kept']);
    assert.notStrictEqual(scheduler._timer, armed, 'the timer for the removed 30m row was re-armed');
    assert.strictEqual(clock.pending(), 1);
    clock.advance(HOUR);
    assert.deepStrictEqual(fires, []);
    clock.advance(HOUR);
    assert.deepStrictEqual(fires.map((f) => f.body), ['kept']);
    assert.strictEqual(scheduler.removeForAgent('nobody'), 0);
    assert.strictEqual(scheduler.removeForAgent(''), 0);
  } finally { cleanup(); }
});

test('MAX_TIMER_MS is the 32-bit signed setTimeout clamp', () => {
  assert.strictEqual(MAX_TIMER_MS, 2147483647);
});

test('operator add: the record carries by:operator; a self-minted one has no by key', () => {
  const { scheduler, store, cleanup } = freshEngine(T0);
  try {
    const op = scheduler.add('t1', 'every 1h', 'reset', { by: 'operator' });
    const self = scheduler.add('t1', 'in 30m', 'ping');
    assert.deepStrictEqual(store.get(op.record.id), {
      id: op.record.id, agent: 't1', kind: 'every', spec: 'every 1h', body: 'reset',
      nextFireAt: T0 + HOUR, createdAt: op.record.createdAt, lastFiredAt: null, by: 'operator',
    });
    assert.deepStrictEqual(store.get(self.record.id), {
      id: self.record.id, agent: 't1', kind: 'in', spec: 'in 30m', body: 'ping',
      nextFireAt: T0 + 30 * MIN, createdAt: self.record.createdAt, lastFiredAt: null,
    });
  } finally { cleanup(); }
});

test('operator row: the seat cannot cancel it; force (the panel path) can', () => {
  const { scheduler, store, cleanup } = freshEngine(T0);
  try {
    const op = scheduler.add('t1', 'every 1h', 'reset', { by: 'operator' });
    assert.strictEqual(scheduler.cancel('t1', op.record.id), false);
    assert.ok(store.get(op.record.id), 'ENTER: still armed after the seat cancel');
    const kinds = reminderLibraryKinds({ scheduler, seatExists: () => true });
    assert.deepStrictEqual(kinds.remove({ agent: 't1', id: op.record.id }), { ok: true });
    assert.strictEqual(store.get(op.record.id), null);
    assert.strictEqual(scheduler.listForAgent('t1').length, 0);
  } finally { cleanup(); }
});

test('operator row: listForAgent still returns it for [agent:remind list]', () => {
  const { scheduler, cleanup } = freshEngine(T0);
  try {
    const op = scheduler.add('t1', 'every 1h', 'reset', { by: 'operator' });
    assert.deepStrictEqual(scheduler.listForAgent('t1').map((r) => [r.id, r.by]), [[op.record.id, 'operator']]);
  } finally { cleanup(); }
});

test('operator row: the fire hands by to deliver, and reminderText marks it as the operator\'s', () => {
  const userData = mkTmpRoot('remsched-ud-');
  const registryDir = mkTmpRoot('remsched-reg-');
  const stores = initStores(userData, { log: console, registryDir });
  const clock = fakeClock(T0);
  const texts = [];
  const scheduler = createRemindScheduler({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, store: stores.reminders,
    deliver: (agent, id, spec, body, by) => texts.push(reminderText(id, spec, body, by)),
  });
  try {
    const op = scheduler.add('t1', 'every 1h', '[agent:context clear] Fresh start', { by: 'operator' });
    const self = scheduler.add('t1', 'in 30m', 'ping');
    clock.advance(HOUR);
    assert.deepStrictEqual(texts, [
      `[${self.record.id} in 30m] ping`,
      `[${op.record.id} every 1h, set by your operator] [agent:context clear] Fresh start`,
    ]);
    assert.strictEqual(reminderText('ab12', 'every 1h', '', 'operator'), '[ab12 every 1h, set by your operator]');
  } finally {
    scheduler.stop();
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(registryDir, { recursive: true, force: true });
  }
});

test('reminderLibraryKinds.add: parser errors verbatim, unknown seat refused, good spec armed as operator', () => {
  const { scheduler, store, cleanup } = freshEngine(T0);
  try {
    const kinds = reminderLibraryKinds({ scheduler, seatExists: (n) => n === 't1' });
    const bad = kinds.add({ agent: 't1' }, { spec: 'every 10s', body: 'x' });
    const parserError = scheduler.add('t1', 'every 10s', 'x').error;
    assert.ok(parserError, 'ENTER: the parser refuses every 10s');
    assert.deepStrictEqual(bad, { ok: false, error: parserError });
    assert.deepStrictEqual(kinds.add({ agent: 'ghost' }, { spec: 'every 1h', body: 'x' }), { ok: false, error: 'no such seat' });
    assert.deepStrictEqual(kinds.add({ agent: 't1' }, { spec: 'for t999 every 1h', body: 'x' }),
      { ok: false, error: 'a ticket binding is not available from the panel' });
    assert.strictEqual(store.list().length, 0);
    const good = kinds.add({ agent: 't1' }, { spec: 'every 1h', body: 'reset' });
    assert.strictEqual(good.ok, true);
    assert.strictEqual(store.get(good.id).by, 'operator');
  } finally { cleanup(); }
});

function fireNowEngine(startMs) {
  const userData = mkTmpRoot('remsched-fire-ud-');
  const registryDir = mkTmpRoot('remsched-fire-reg-');
  const stores = initStores(userData, { log: console, registryDir });
  const clock = fakeClock(startMs);
  const delivered = [];
  const scheduler = createRemindScheduler({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    store: stores.reminders, deliver: (agent, id, spec, body, by) => delivered.push({ agent, id, spec, body, by }),
  });
  return {
    scheduler, clock, delivered, store: stores.reminders,
    cleanup() {
      scheduler.stop();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(registryDir, { recursive: true, force: true });
    },
  };
}

test('fireNow: an on context row delivers once and is kept', () => {
  const { scheduler, delivered, store, cleanup } = fireNowEngine(T0);
  try {
    const r = scheduler.add('t1', 'on context 80%', 'clear with a briefing');
    assert.deepStrictEqual(scheduler.fireNow('t1', r.record.id), { ok: true, kept: true });
    assert.deepStrictEqual(delivered, [{ agent: 't1', id: r.record.id, spec: 'on context 80%', body: 'clear with a briefing', by: undefined }]);
    assert.strictEqual(store.get(r.record.id).id, r.record.id);
  } finally { cleanup(); }
});

test('fireNow: a one-shot delivers once and is spent', () => {
  const { scheduler, clock, delivered, store, cleanup } = fireNowEngine(T0);
  try {
    const r = scheduler.add('t1', 'in 30m', 'ping', { by: 'operator' });
    clock.set(T0 + 5 * MIN);
    assert.deepStrictEqual(scheduler.fireNow('t1', r.record.id), { ok: true, kept: false });
    assert.deepStrictEqual(delivered, [{ agent: 't1', id: r.record.id, spec: 'in 30m', body: 'ping', by: 'operator' }]);
    assert.strictEqual(store.get(r.record.id), null);
    clock.advance(HOUR);
    assert.strictEqual(delivered.length, 1);
  } finally { cleanup(); }
});

test('fireNow: an every row delivers once and re-times its period from now', () => {
  const { scheduler, clock, delivered, store, cleanup } = fireNowEngine(T0);
  try {
    const r = scheduler.add('t1', 'every 30m', 'clear your context');
    const t = T0 + 10 * MIN;
    clock.set(t);
    assert.deepStrictEqual(scheduler.fireNow('t1', r.record.id), { ok: true, kept: true });
    assert.deepStrictEqual(delivered, [{ agent: 't1', id: r.record.id, spec: 'every 30m', body: 'clear your context', by: undefined }]);
    const after = store.get(r.record.id);
    assert.strictEqual(after.lastFiredAt, t);
    assert.strictEqual(after.nextFireAt, t + 30 * MIN);
  } finally { cleanup(); }
});

test('fireNow: an on compact row delivers once and stays event-only', () => {
  const { scheduler, delivered, store, cleanup } = fireNowEngine(T0);
  try {
    const r = scheduler.add('t1', 'on compact', 'reassess');
    assert.deepStrictEqual(scheduler.fireNow('t1', r.record.id), { ok: true, kept: true });
    assert.strictEqual(delivered.length, 1);
    const after = store.get(r.record.id);
    assert.strictEqual(after.nextFireAt, null);
    assert.strictEqual(after.lastFiredAt, T0);
  } finally { cleanup(); }
});

test('fireNow: an agent mismatch or unknown id is no such reminder and delivers nothing', () => {
  const { scheduler, delivered, store, cleanup } = fireNowEngine(T0);
  try {
    const r = scheduler.add('t1', 'in 30m', 'x');
    assert.deepStrictEqual(scheduler.fireNow('t2', r.record.id), { ok: false, error: 'no such reminder' });
    assert.deepStrictEqual(scheduler.fireNow('t1', 'nope'), { ok: false, error: 'no such reminder' });
    assert.strictEqual(delivered.length, 0);
    assert.ok(store.get(r.record.id));
  } finally { cleanup(); }
});

test('t2035 a deferred, errored or throwing deliver keeps a one-shot row and retries it a minute later', () => {
  const userData = mkTmpRoot('remsched-ud-');
  const registryDir = mkTmpRoot('remsched-reg-');
  const stores = initStores(userData, { log: console, registryDir });
  const clock = fakeClock(T0);
  const calls = [];
  const replies = { deferred: ['deferred', 'delivered'], error: ['error', 'delivered'], threw: ['throw', 'delivered'] };
  const scheduler = createRemindScheduler({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, store: stores.reminders,
    deliver: (agent, id, spec, body) => {
      calls.push(body);
      const r = replies[body].shift();
      if (r === 'throw') throw new Error('boom');
      return r;
    },
  });
  try {
    for (const body of Object.keys(replies)) assert.strictEqual(scheduler.add('t1', 'in 10m', body).ok, true);
    clock.advance(10 * MIN);
    assert.deepStrictEqual(calls.sort(), ['deferred', 'error', 'threw'], 'ENTER: each row fired once');
    const kept = scheduler.listForAgent('t1');
    assert.deepStrictEqual(kept.map((r) => r.body).sort(), ['deferred', 'error', 'threw']);
    assert.ok(kept.every((r) => r.nextFireAt === T0 + 11 * MIN && r.lastFiredAt === null), JSON.stringify(kept));
    clock.advance(MIN);
    assert.strictEqual(calls.length, 6);
    assert.deepStrictEqual(scheduler.listForAgent('t1'), [], 'delivered on the retry → spent');
  } finally {
    scheduler.stop();
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(registryDir, { recursive: true, force: true });
  }
});

test('t2035 a deferred recurring row retries in a minute instead of skipping to its next period', () => {
  const userData = mkTmpRoot('remsched-ud-');
  const registryDir = mkTmpRoot('remsched-reg-');
  const stores = initStores(userData, { log: console, registryDir });
  const clock = fakeClock(T0);
  const replies = ['deferred', 'delivered'];
  const scheduler = createRemindScheduler({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, store: stores.reminders,
    deliver: () => replies.shift(),
  });
  try {
    scheduler.add('t1', 'every 1h', 'tick');
    clock.advance(HOUR);
    assert.strictEqual(scheduler.listForAgent('t1')[0].nextFireAt, T0 + HOUR + MIN);
    clock.advance(MIN);
    assert.strictEqual(replies.length, 0, 'ENTER: the retry fired');
    assert.strictEqual(scheduler.listForAgent('t1')[0].nextFireAt, T0 + 2 * HOUR + MIN);
  } finally {
    scheduler.stop();
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(registryDir, { recursive: true, force: true });
  }
});

const AS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;
const onDisk = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'reminders.json'), 'utf-8'));

test('unwritable file: a due one-shot is delivered once in 20 ticks, then removed when the write works', { skip: AS_ROOT }, (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const { scheduler, clock, fires, store, userData, cleanup } = freshEngine(T0);
  try {
    const { record } = scheduler.add('a', 'in 1m', 'x');
    fs.chmodSync(userData, 0o500);
    for (let i = 0; i < 20; i++) assert.strictEqual(clock.step(), true);
    assert.strictEqual(fires.length, 1);
    assert.strictEqual(clock.now(), T0 + MIN + 19 * MIN);
    assert.strictEqual(onDisk(userData).length, 1);
    assert.strictEqual(errors.mock.calls.filter((c) => String(c.arguments[0]).includes(record.id)).length, 1);
    assert.strictEqual(errors.mock.callCount(), 2);
    assert.strictEqual(store.markFired(record.id, 1, 2), false);
    assert.strictEqual(store.remove(record.id), false);
    fs.chmodSync(userData, 0o700);
    assert.strictEqual(clock.step(), true);
    assert.deepStrictEqual(onDisk(userData), []);
    assert.strictEqual(fires.length, 1);
    assert.strictEqual(clock.pending(), 0);
  } finally { fs.chmodSync(userData, 0o700); cleanup(); }
});

test('unwritable file: a recurring reminder fires once per period, and the saved row catches up', { skip: AS_ROOT }, (t) => {
  t.mock.method(console, 'error', () => {});
  const { scheduler, clock, fires, store, userData, cleanup } = freshEngine(T0);
  try {
    const { record } = scheduler.add('a', 'every 5m', 'x');
    fs.chmodSync(userData, 0o500);
    clock.advance(20 * MIN);
    assert.strictEqual(fires.length, 4);
    assert.strictEqual(onDisk(userData)[0].nextFireAt, T0 + 5 * MIN);
    fs.chmodSync(userData, 0o700);
    clock.advance(MIN);
    assert.strictEqual(fires.length, 4);
    assert.strictEqual(store.get(record.id).nextFireAt, T0 + 25 * MIN);
    assert.strictEqual(store.get(record.id).lastFiredAt, T0 + 20 * MIN);
  } finally { fs.chmodSync(userData, 0o700); cleanup(); }
});

test('unwritable file: a spent one-shot still on disk does not swallow a new identical add', { skip: AS_ROOT }, (t) => {
  t.mock.method(console, 'error', () => {});
  const { scheduler, clock, store, userData, cleanup } = freshEngine(T0);
  try {
    const { record } = scheduler.add('a', 'in 1m', 'x');
    fs.chmodSync(userData, 0o500);
    clock.advance(MIN);
    fs.chmodSync(userData, 0o700);
    const again = scheduler.add('a', 'in 1m', 'x');
    assert.strictEqual(again.duplicate, undefined);
    assert.notStrictEqual(again.id, record.id);
    assert.strictEqual(store.list().length, 2);
  } finally { fs.chmodSync(userData, 0o700); cleanup(); }
});

const HIGH = { tok: 150000, pct: 75 };
const LOW = { tok: 20000, pct: 10 };

function ctxEngine(t, markArmed) {
  const e = freshEngine(T0);
  const errors = t.mock.method(console, 'error', () => {});
  const fires = [];
  const scheduler = createRemindScheduler({
    now: e.clock.now, setTimer: e.clock.setTimer, clearTimer: e.clock.clearTimer,
    store: { ...e.store, markArmed }, deliver: (agent, id) => fires.push(id),
  });
  const { record } = scheduler.add('t1', 'on context 150k', 'compact now');
  const logged = () => errors.mock.calls.filter((c) => String(c.arguments[0]).includes(record.id)).length;
  return { ...e, scheduler, fires, record, logged };
}

const throwingMark = () => { throw new Error('EACCES'); };

test('on context, mark write throws: one delivery per crossing', (t) => {
  const { scheduler, fires, record, cleanup } = ctxEngine(t, throwingMark);
  try {
    assert.strictEqual(scheduler.fireContextFor('t1', HIGH), 1);
    assert.strictEqual(scheduler.fireContextFor('t1', HIGH), 0);
    assert.deepStrictEqual(fires, [record.id]);
    scheduler.fireContextFor('t1', LOW);
    assert.strictEqual(scheduler.fireContextFor('t1', HIGH), 1);
    assert.strictEqual(scheduler.fireContextFor('t1', HIGH), 0);
    assert.deepStrictEqual(fires, [record.id, record.id]);
  } finally { cleanup(); }
});

test('on context, mark write silently lost: one delivery per crossing', (t) => {
  const { scheduler, fires, record, cleanup } = ctxEngine(t, () => true);
  try {
    scheduler.fireContextFor('t1', HIGH);
    scheduler.fireContextFor('t1', HIGH);
    assert.deepStrictEqual(fires, [record.id]);
  } finally { cleanup(); }
});

test('on context, mark write throws: ten failed writes log one line', (t) => {
  let writes = 0;
  const { scheduler, fires, logged, cleanup } = ctxEngine(t, () => { writes++; throwingMark(); });
  try {
    for (let i = 0; i < 10; i++) scheduler.fireContextFor('t1', HIGH);
    assert.strictEqual(writes, 10);
    assert.strictEqual(fires.length, 1);
    assert.strictEqual(logged(), 1);
    scheduler.fireContextFor('t1', LOW);
    scheduler.fireContextFor('t1', HIGH);
    assert.strictEqual(logged(), 1);
  } finally { cleanup(); }
});

test('on context: a held mark is saved by a later check once writes work', (t) => {
  let broken = true;
  let real;
  const { scheduler, fires, record, store, cleanup } = ctxEngine(t, (...a) => (broken ? throwingMark() : real.markArmed(...a)));
  real = store;
  try {
    scheduler.fireContextFor('t1', HIGH);
    broken = false;
    scheduler.fireContextFor('t1', HIGH);
    assert.strictEqual(fires.length, 1);
    assert.deepStrictEqual(store.get(record.id), { ...record, armed: false, lastFiredAt: T0 });
  } finally { cleanup(); }
});

test('on context: a failed re-arm still lets the next climb fire once', (t) => {
  let broken = false;
  let real;
  const { scheduler, fires, store, cleanup } = ctxEngine(t, (...a) => (broken ? throwingMark() : real.markArmed(...a)));
  real = store;
  try {
    scheduler.fireContextFor('t1', HIGH);
    broken = true;
    scheduler.fireContextFor('t1', LOW);
    scheduler.fireContextFor('t1', HIGH);
    scheduler.fireContextFor('t1', HIGH);
    assert.strictEqual(fires.length, 2);
  } finally { cleanup(); }
});

test('on context, working store: the saved record is unchanged by the hold', (t) => {
  let real;
  const { scheduler, fires, record, store, logged, cleanup } = ctxEngine(t, (...a) => real.markArmed(...a));
  real = store;
  try {
    scheduler.fireContextFor('t1', HIGH);
    scheduler.fireContextFor('t1', HIGH);
    assert.deepStrictEqual(store.get(record.id), { ...record, armed: false, lastFiredAt: T0 });
    scheduler.fireContextFor('t1', LOW);
    assert.deepStrictEqual(store.get(record.id), { ...record, armed: true, lastFiredAt: T0 });
    assert.strictEqual(fires.length, 1);
    assert.strictEqual(logged(), 0);
  } finally { cleanup(); }
});
