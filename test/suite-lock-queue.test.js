'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createSuiteLock } = require('../scripts/run-tests.js');

const MIN = 60 * 1000;
const T0 = 1_800_000_000_000;

function mkBox({ expectedMs = 14 * MIN } = {}) {
  const root = mkTmpRoot('suite-lock-queue-');
  const lock = path.join(root, '.test-digest.lock');
  const box = { root, lock, queue: `${lock}.queue`, marker: path.join(root, '.test-digest.merge-waiting'), at: T0, alive: new Set(), idOf: {} };
  box.hold = (pid) => {
    fs.rmSync(lock, { recursive: true, force: true });
    if (pid === null) return;
    box.alive.add(pid);
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), String(pid));
    fs.utimesSync(path.join(lock, 'pid'), box.at / 1000, box.at / 1000);
  };
  box.holder = () => {
    try { return Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8')); } catch { return null; }
  };
  box.run = (pid, opts = {}) => {
    box.alive.add(pid);
    const w = { pid, notes: [], refused: null };
    const l = createSuiteLock({
      lock, root: `/work/wt-${pid}`, waitMs: 90 * MIN, holderMs: 22 * MIN, pid, now: () => box.at,
      kill: (p) => { if (!box.alive.has(p)) throw new Error('ESRCH'); },
      identity: (p) => box.idOf[p] || `${process.platform === 'linux' ? '' : 'utc:'}start-of-${p}`,
      note: (line) => w.notes.push(line),
      fail: (msg) => { w.refused = msg; throw new Error(`refused: ${msg}`); },
      expectedMs: () => expectedMs, suiteOf: () => ' of a ~14 min suite',
      ...opts,
    });
    w.step = () => {
      const got = l.step();
      if (got) fs.utimesSync(path.join(lock, 'pid'), box.at / 1000, box.at / 1000);
      return got;
    };
    w.refusal = () => { assert.throws(() => l.step(), /refused: /); return w.refused; };
    return w;
  };
  box.done = () => fs.rmSync(root, { recursive: true, force: true });
  return box;
}

test('suite queue: three waiters take the lock in the order they started waiting, whatever order they poll in', () => {
  const box = mkBox();
  try {
    box.hold(100);
    const [a, b, c] = [201, 202, 203].map((pid) => box.run(pid));
    assert.deepStrictEqual([a, b, c].map((w) => w.step()), [false, false, false]);
    const order = [];
    for (let round = 0; round < 3; round += 1) {
      box.hold(null);
      const got = [c, b, a].filter((w) => !order.includes(w.pid) && w.step());
      order.push(...got.map((w) => w.pid));
      assert.strictEqual(box.holder(), order[order.length - 1]);
    }
    assert.deepStrictEqual(order, [201, 202, 203]);
    assert.ok(!fs.existsSync(box.queue), 'the emptied queue leaves nothing behind');
  } finally { box.done(); }
});

test('suite queue: a run that arrives while the lock is free does not overtake one already waiting', () => {
  const box = mkBox();
  try {
    box.hold(100);
    const early = box.run(201);
    assert.strictEqual(early.step(), false);
    box.hold(null);
    const late = box.run(202);
    assert.strictEqual(late.step(), false);
    assert.strictEqual(box.holder(), null, 'the later arrival left the free lock alone');
    assert.deepStrictEqual(late.notes, ['queued behind pid 201 in /work/wt-201 (next in line for the suite lock), place 2 in the queue']);
    assert.strictEqual(early.step(), true);
    assert.strictEqual(late.step(), false);
    box.hold(null);
    assert.strictEqual(late.step(), true);
  } finally { box.done(); }
});

test('suite queue: with no wait a run refuses at once, behind a holder or behind a waiter, and leaves no place', () => {
  const box = mkBox();
  try {
    box.hold(100);
    const waiter = box.run(201);
    waiter.step();
    const held = box.run(202, { waitMs: 0 });
    assert.match(held.refusal(), /^another suite run is already going \(pid 100, running 0:00 of a ~14 min suite\) - waited 0s; re-emit the command, it queues behind the holder\./);
    box.hold(null);
    const free = box.run(203, { waitMs: 0 });
    assert.match(free.refusal(), /^another suite run is already going \(pid 201, next in line for the suite lock\) - waited 0s;/);
    assert.deepStrictEqual(fs.readdirSync(box.queue).map((n) => n.split('-')[2]), ['201']);
    assert.strictEqual(waiter.step(), true);
  } finally { box.done(); }
});

for (const row of [
  { how: 'dead', kill: (box) => box.alive.delete(201) },
  { how: 'a pid now worn by another process', kill: (box) => { box.idOf[201] = `${process.platform === 'linux' ? '' : 'utc:'}another-start`; } },
]) {
  test(`suite queue: a waiter that is ${row.how} loses its place and the next one is served`, () => {
    const box = mkBox();
    try {
      box.hold(100);
      const a = box.run(201);
      const b = box.run(202);
      a.step();
      b.step();
      assert.strictEqual(fs.readdirSync(box.queue).length, 2, 'ENTER: both are queued');
      row.kill(box);
      box.hold(null);
      const c = box.run(203);
      assert.strictEqual(c.step(), false, 'ENTER: the live waiter is still ahead of the newcomer');
      assert.strictEqual(b.step(), true);
    } finally { box.done(); }
  });
}

test('suite queue: a moving queue of 14 min suites is waited out past the per-holder limit, with one line per place', () => {
  const box = mkBox();
  try {
    box.hold(100);
    const ahead = [201, 202, 203, 204].map((pid) => box.run(pid));
    ahead.forEach((w) => w.step());
    const last = box.run(205);
    last.step();
    for (const w of ahead) {
      for (let m = 0; m < 14; m += 1) { box.at += MIN; assert.strictEqual(last.step(), false); }
      box.hold(null);
      assert.strictEqual(w.step(), true);
      last.step();
      last.step();
    }
    box.at += 14 * MIN;
    box.hold(null);
    assert.strictEqual(last.step(), true);
    assert.deepStrictEqual(last.notes, [
      'queued behind pid 100 (running 0:00 of a ~14 min suite), place 5 in the queue',
      'now place 4 in the queue, behind pid 201 (running 0:00 of a ~14 min suite)',
      'now place 3 in the queue, behind pid 202 (running 0:00 of a ~14 min suite)',
      'now place 2 in the queue, behind pid 203 (running 0:00 of a ~14 min suite)',
      'now place 1 in the queue, behind pid 204 (running 0:00 of a ~14 min suite)',
      'lock acquired after 70:00',
    ]);
  } finally { box.done(); }
});

test('suite queue: one holder that never finishes is refused at the per-holder limit, as wedged, even after the queue moved', () => {
  const box = mkBox();
  try {
    box.hold(100);
    const w = box.run(12345);
    w.step();
    box.at += 10 * MIN;
    box.hold(23456);
    w.step();
    box.at += 22 * MIN - 1;
    assert.strictEqual(w.step(), false, 'ENTER: the limit runs from the holder change, not from the start of the wait');
    box.at += 1;
    const text = w.refusal();
    assert.ok(text.startsWith('another suite run is already going (pid 23456, running 22:00 of a ~14 min suite) - waited 32 min; '
      + 'looks wedged (same pid, over its expected time); re-emit the command, it queues again. '), text);
    assert.ok(text.includes(`kill 23456 && rm -rf ${box.lock}`), text);
    assert.ok(`run-tests: ${text}`.indexOf('it queues again.') + 'it queues again.'.length <= 200, 'the re-emit survives the 200 character cut');
    assert.ok(!fs.existsSync(box.queue), 'the refused run gives its place up');
  } finally { box.done(); }
});

test('suite queue: a holder inside its expected time is not called wedged when a short wait runs out', () => {
  const box = mkBox();
  try {
    box.hold(100);
    const w = box.run(201, { waitMs: 5 * MIN });
    w.step();
    box.at += 5 * MIN;
    assert.match(w.refusal(), /- waited 5 min; same pid all that time; re-emit the command, it queues again\./);
  } finally { box.done(); }
});

test('suite queue: a queue that keeps moving past the ceiling is refused, and the text counts the runs served', () => {
  const box = mkBox();
  try {
    box.hold(11110);
    const w = box.run(12345);
    w.step();
    for (let n = 1; n <= 6; n += 1) {
      box.at += 14 * MIN;
      box.hold(11110 + n);
      assert.strictEqual(w.step(), false);
    }
    box.at += 6 * MIN;
    const text = w.refusal();
    assert.ok(text.startsWith('another suite run is already going (pid 11116, running 6:00 of a ~14 min suite) - waited 90 min; '
      + 'limit reached in a moving queue (6 runs served ahead); re-emit the command, it queues again. '), text);
    assert.ok(`run-tests: ${text}`.indexOf('it queues again.') + 'it queues again.'.length <= 200, 'the re-emit survives the 200 character cut');
  } finally { box.done(); }
});

test('suite queue: the merge\'s own run goes ahead of waiting runs, which hold their places while the marker is fresh', () => {
  const box = mkBox();
  try {
    box.hold(100);
    const a = box.run(201);
    const b = box.run(202);
    a.step();
    b.step();
    box.at += 30 * MIN;
    box.hold(null);
    fs.writeFileSync(box.marker, JSON.stringify({ ticket: 't9', at: box.at }));
    assert.strictEqual(a.step(), false);
    assert.strictEqual(a.notes[a.notes.length - 1], 'waiting for the queued merge of t9 to take the suite lock first');
    const m = box.run(300, { merge: true });
    assert.strictEqual(m.step(), true);
    fs.rmSync(box.marker);
    const m2 = box.run(301, { merge: true });
    assert.strictEqual(m2.step(), false);
    box.hold(null);
    assert.deepStrictEqual([b.step(), a.step(), m2.step()], [false, false, true]);
    box.hold(null);
    assert.deepStrictEqual([b.step(), a.step()], [false, true]);
  } finally { box.done(); }
});

test('suite queue: two holders that died hours apart do not use up a waiter\'s reclaims', () => {
  const box = mkBox();
  try {
    box.hold(100);
    const w = box.run(201);
    w.step();
    const realRename = fs.renameSync;
    let taken = 0;
    fs.renameSync = (from, to) => {
      realRename(from, to);
      if (to === `${box.lock}.stale-201` && taken < 2) { taken += 1; box.hold(300 + taken); }
    };
    try {
      box.alive.delete(100);
      assert.strictEqual(w.step(), false, 'ENTER: another run took the lock right after the first reclaim');
      box.alive.delete(301);
      assert.strictEqual(w.step(), false);
    } finally { fs.renameSync = realRename; }
    assert.strictEqual(taken, 2, 'ENTER: both dead holders were reclaimed by this waiter');
    box.hold(null);
    assert.strictEqual(w.step(), true);
  } finally { box.done(); }
});

test('suite queue: the shipped limits hold a five-deep queue of 14 min suites, and a full-length run is never called wedged', () => {
  const num = (src, name) => {
    const m = new RegExp(`^const ${name} = ([0-9* ]+);`, 'm').exec(src);
    assert.ok(m, `ENTER: ${name} is a literal product`);
    return m[1].split('*').reduce((n, f) => n * Number(f), 1);
  };
  const runner = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'run-tests.js'), 'utf8');
  const loop = fs.readFileSync(path.join(__dirname, '..', 'team-tickets.js'), 'utf8');
  const holder = num(runner, 'LOCK_HOLDER_WAIT_MS');
  assert.ok(holder > num(runner, 'RUN_TIMEOUT_MS'));
  assert.ok(num(loop, 'TICKET_SUITE_LOCK_WAIT_MS') >= 6 * 14 * MIN);
});

test('suite queue: the runner itself refuses a wedged holder at its own per-holder limit, far short of its whole wait', () => {
  const box = mkBox();
  try {
    fs.mkdirSync(path.join(box.root, 'scripts'));
    for (const f of ['run-tests.js', 'test-escapes.js']) fs.copyFileSync(path.join(__dirname, '..', 'scripts', f), path.join(box.root, 'scripts', f));
    fs.writeFileSync(path.join(box.root, '.test-digest.last'), '60000\n');
    const hook = path.join(box.root, 'fast.js');
    fs.writeFileSync(hook, 'const real = Date.now; const t0 = real(); Date.now = () => t0 + (real() - t0) * 4000;\n');
    fs.mkdirSync(box.lock);
    fs.writeFileSync(path.join(box.lock, 'pid'), String(process.pid));
    const env = { ...process.env, CLODEX_TEST_LOCK_WAIT_MS: '1000000000' };
    for (const k of ['NODE_TEST_CONTEXT', 'CLODEX_TEST_LOCK_DIR', 'CLODEX_TEST_LOCK_NOTE_FD', 'CLODEX_TEST_LOCK_MERGE']) delete env[k];
    const res = spawnSync(process.execPath, ['-r', hook, path.join(box.root, 'scripts', 'run-tests.js')], { encoding: 'utf8', cwd: box.root, env, timeout: 60000, killSignal: 'SIGKILL' });
    const m = /\(pid (\d+), running [\d:]+ of a ~1 min suite\) - waited (\d+) min; looks wedged \(same pid, over its expected time\)/.exec(res.stderr);
    assert.ok(m, res.stderr);
    assert.strictEqual(Number(m[1]), process.pid);
    assert.ok(Number(m[2]) >= 22 && Number(m[2]) < 16000, `waited ${m[2]} min`);
    assert.strictEqual(res.status, 1);
  } finally { box.done(); }
});

test('suite queue: a waiter whose starter is gone leaves the queue on its next look and never takes the lock', () => {
  const box = mkBox();
  try {
    box.hold(100);
    let gone = false;
    const w = box.run(201, { orphaned: () => gone });
    assert.strictEqual(w.step(), false);
    assert.ok(fs.existsSync(box.queue) && fs.readdirSync(box.queue).length === 1, 'ENTER: the waiter holds a place in the queue');
    box.hold(null);
    gone = true;
    assert.strictEqual(w.refusal(), 'the process that started this run is gone (its parent pid changed); left the suite queue without taking the lock');
    assert.strictEqual(box.holder(), null, 'the free lock was left alone');
    assert.ok(!fs.existsSync(box.queue), 'and the place was given up');
  } finally { box.done(); }
});
