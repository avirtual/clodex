'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createLoopStall, createLoopWork } = require('../loop-stall');

const WALL0 = Date.parse('2026-11-23T04:00:00.000Z');

function rig() {
  const lines = [];
  const timers = new Map();
  let nextId = 1;
  let unrefs = 0;
  let mono = 1000;
  const ls = createLoopStall({
    log: { warn: (tag, msg) => lines.push(`${tag}: ${msg}`) },
    now: () => mono,
    wallNow: () => WALL0 + mono,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return { id, unref() { unrefs++; } };
    },
    clearTimer: (h) => { timers.delete(h.id); },
  });
  const fn = () => [...timers.values()][0].fn;
  return {
    ls, lines, timers,
    unrefs: () => unrefs,
    tick(lateMs) { const f = fn(); mono += 500 + lateMs; f(); },
    tickWith(f, lateMs) { mono += 500 + lateMs; f(); },
    fn,
  };
}

test('ticks on time: no line and zero stats; the timer is armed at 500 ms and unref\'d', () => {
  const r = rig();
  r.ls.start();
  assert.strictEqual(r.timers.size, 1);
  assert.strictEqual([...r.timers.values()][0].ms, 500);
  assert.strictEqual(r.unrefs(), 1);
  for (let i = 0; i < 5; i++) r.tick(0);
  r.tick(12);
  assert.deepStrictEqual(r.lines, []);
  assert.deepStrictEqual(r.ls.stats(), { stalls: 0, longestMs: 0, lastAt: null });
});

test('one tick 2300 ms late logs the literal line and counts it', () => {
  const r = rig();
  r.ls.start();
  r.tick(2300);
  assert.deepStrictEqual(r.lines, ['loop: main process blocked for 2300 ms (ended 2026-11-23T04:00:03.800Z)']);
  assert.deepStrictEqual(r.ls.stats(), { stalls: 1, longestMs: 2300, lastAt: WALL0 + 3800 });
});

test('999 ms late is quiet, 1000 ms late logs', () => {
  const r = rig();
  r.ls.start();
  r.tick(999);
  assert.deepStrictEqual(r.lines, []);
  r.tick(1000);
  assert.strictEqual(r.lines.length, 1);
  assert.match(r.lines[0], /^loop: main process blocked for 1000 ms \(ended /);
});

test('stalls inside 10 s are held and carried on the next line after the window', () => {
  const r = rig();
  r.ls.start();
  r.tick(1200);
  assert.deepStrictEqual(r.lines, ['loop: main process blocked for 1200 ms (ended 2026-11-23T04:00:02.700Z)']);
  r.tick(4000);
  r.tick(1500);
  assert.strictEqual(r.lines.length, 1);
  assert.deepStrictEqual(r.ls.stats(), { stalls: 3, longestMs: 4000, lastAt: WALL0 + 9200 });
  for (let i = 0; i < 4; i++) r.tick(0);
  r.tick(1100);
  assert.strictEqual(r.lines.length, 2);
  assert.strictEqual(r.lines[1], 'loop: main process blocked for 1100 ms (ended 2026-11-23T04:00:12.800Z) +2 more, longest 4000 ms');
  assert.deepStrictEqual(r.ls.stats(), { stalls: 4, longestMs: 4000, lastAt: WALL0 + 12800 });
});

test('a gap over 60 s is reported as blocked or suspended', () => {
  const r = rig();
  r.ls.start();
  r.tick(90000);
  assert.deepStrictEqual(r.lines, ['loop: main process blocked or suspended for 90000 ms (ended 2026-11-23T04:01:31.500Z)']);
  r.tick(60000);
  assert.strictEqual(r.lines[1], 'loop: main process blocked for 60000 ms (ended 2026-11-23T04:02:32.000Z)');
});

test('stop() clears the timer and a later late tick prints nothing', () => {
  const r = rig();
  r.ls.start();
  const f = r.fn();
  r.ls.stop();
  assert.strictEqual(r.timers.size, 0);
  r.tickWith(f, 5000);
  assert.deepStrictEqual(r.lines, []);
  assert.deepStrictEqual(r.ls.stats(), { stalls: 0, longestMs: 0, lastAt: null });
});

test('engine.js starts one loop stall after the log exists and stops it in shutdown', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  assert.strictEqual(src.split('createLoopStall({ log })').length - 1, 1);
  assert.strictEqual(src.split('loopStall.start()').length - 1, 1);
  assert.strictEqual(src.split('loopStall.stop()').length - 1, 1);
  const shutdown = src.slice(src.indexOf('  function shutdown() {'), src.indexOf('\n  }\n', src.indexOf('  function shutdown() {')));
  assert.ok(shutdown.includes('try { loopStall.stop(); } catch {}'));
  assert.ok(src.indexOf('loopStall.start()') < src.indexOf('  function shutdown() {'));
});

function workRig() {
  let mono = 0;
  const work = createLoopWork({ now: () => mono });
  return { work, spend: (ms) => { mono += ms; } };
}

test('a stall line names the longest labelled work since the last tick, by its own time', () => {
  const lines = [];
  const { work, spend } = workRig();
  let mono = 0;
  let fire = null;
  const ls = createLoopStall({
    log: { warn: (tag, msg) => lines.push(`${tag}: ${msg}`) }, work, now: () => mono, wallNow: () => WALL0,
    setTimer: (fn) => { fire = fn; return 1; }, clearTimer: () => {},
  });
  const tick = (late) => { mono += 500 + late; fire(); };
  ls.start();
  work.run('ipc a:b', () => { spend(200); work.run('git (sync)', () => spend(900)); });
  tick(1100);
  assert.deepStrictEqual(lines, ['loop: main process blocked for 1100 ms (ended 2026-11-23T04:00:00.000Z); work: git (sync) 900 ms']);
  work.run('ipc c:d', () => spend(3900));
  tick(4000);
  tick(1200);
  for (let i = 0; i < 20; i++) tick(0);
  tick(1300);
  assert.strictEqual(lines[1], 'loop: main process blocked for 1300 ms (ended 2026-11-23T04:00:00.000Z) +2 more, longest 4000 ms (work: ipc c:d 3900 ms)');
});

test('work under 100 ms is not named; a span is named while open and on the tick after it ends', () => {
  const { work, spend } = workRig();
  const logged = [];
  const log = { info: (tag, msg) => logged.push(`${tag}: ${msg}`) };
  work.run('ipc x', () => spend(99));
  assert.strictEqual(work.take(), '');
  work.run('ipc x', () => spend(100));
  assert.strictEqual(work.take(), 'work: ipc x 100 ms');
  const end = work.span('seat spawn', log);
  spend(300);
  assert.strictEqual(work.take(), 'in flight: seat spawn');
  spend(201);
  end();
  end();
  assert.strictEqual(work.take(), 'in flight: seat spawn');
  assert.strictEqual(work.take(), '');
  assert.deepStrictEqual(logged, ['session: seat spawn took 501 ms']);
  const quick = work.span('seat end', log);
  spend(500);
  quick();
  assert.strictEqual(logged.length, 1, 'exactly 500 ms is not logged');
});

test('labelled work passes its value and its throw through, and a throw still counts', () => {
  const { work, spend } = workRig();
  assert.strictEqual(work.run('a', () => 7), 7);
  assert.throws(() => work.run('b', () => { spend(150); throw new Error('boom'); }), /boom/);
  assert.strictEqual(work.take(), 'work: b 150 ms');
});

test('an IPC handler registered through registerIpcHandlers runs under its channel label', () => {
  const { registerIpcHandlers } = require('../ipc-handlers');
  const { loopWork } = require('../loop-stall');
  const handlers = new Map();
  const labels = [];
  const real = loopWork.run;
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => handlers.set(ch, fn), log: { info() {}, warn() {}, error() {} },
    idlePause: { current: () => 'shown' },
  });
  loopWork.run = (label, fn) => { labels.push(label); return real(label, fn); };
  try { assert.strictEqual(handlers.get('idlePause:current')({}), 'shown'); } finally { loopWork.run = real; }
  assert.deepStrictEqual(labels, ['ipc idlePause:current']);
});

test('a seat spawn and a seat end are spans, closed on a failed spawn too', async () => {
  const { mk } = require('./lib/session-fixtures');
  const { loopWork } = require('../loop-stall');
  const m = mk({ getPersistence: () => ({ list: () => [], get: () => null }) });
  const spans = [];
  const real = loopWork.span;
  loopWork.span = (label, log) => { const end = real(label, log); spans.push(`${label} start`); return () => { spans.push(`${label} end`); end(); }; };
  try {
    m._createReserved = async () => { throw new Error('no pty here'); };
    await assert.rejects(m.create('x', 'claude', '/w'), /no pty here/);
    m._cleanup('absent');
    m._cleanupSeat = () => {};
    m.sessions.set('y', { name: 'y' });
    m._cleanup('y');
  } finally { loopWork.span = real; }
  assert.deepStrictEqual(spans, ['seat spawn start', 'seat spawn end', 'seat end start', 'seat end end']);
});
