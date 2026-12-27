'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { createState, detect, noteBody, LIMITS } = require('../host-memory-watch');

const MB = 1024 * 1024;
const GB = 1024 * MB;
const T0 = Date.UTC(2026, 11, 26, 8, 0, 0);
const STEP = 5 * 60 * 1000;
const LIMIT = 48 * GB;

const proc = (pid, rss, over = {}) => ({ pid, start: 'Sat Dec 26 08:00:01 2026', uid: 501, rss, name: `p${pid}`, ...over });
const vm = (over) => proc(1, 17 * GB, { name: 'vm', ...over });
const sample = (i, procs, over = {}) => ({ at: T0 + i * STEP, limitBytes: LIMIT, limitKind: 'physical', pressure: 'normal', fill: null, kills: null, swapUsedBytes: 0, procs, ...over });
const missed = (i) => sample(i, null, { pressure: null, swapUsedBytes: null });

function replay(samples, state = createState({ ownUid: 501 })) {
  const notes = [];
  samples.forEach((s, i) => {
    const r = detect(state, s);
    state = r.state;
    for (const n of r.notes) notes.push({ i, ...n });
  });
  return { notes, state, marks: notes.map((n) => [n.i, n.trigger]) };
}
const run = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const levels = (list) => list.map((pressure, i) => sample(i, [vm()], { pressure }));

test('T1 the measured leak from 0.5 GB beside a flat 17 GB process: one note at sample 23, then one more at critical', () => {
  const leak = (i, over) => sample(i, [vm(), proc(2, (512 + 108 * i) * MB, { name: 'leaky' })], over);
  const steady = replay(run(500, (i) => leak(i)));
  assert.deepStrictEqual(steady.marks, [[23, 'runaway']]);
  assert.deepStrictEqual(steady.notes[0].top, [
    { label: 'vm', rss: 17 * GB, trend: 'steady' },
    { label: 'leaky', rss: 2996 * MB, trend: 'grew 2.4 GB in the last 1.9 h' },
  ]);
  const turned = replay(run(520, (i) => leak(i, i >= 500 ? { pressure: 'critical' } : {})));
  assert.deepStrictEqual(turned.marks, [[23, 'runaway'], [500, 'critical']]);
});

test('T1 a faster leak is named by the doubling rule at its twelfth sample', () => {
  const { marks } = replay(run(23, (i) => sample(i, [vm(), proc(2, (3072 + 400 * i) * MB)])));
  assert.deepStrictEqual(marks, [[11, 'runaway']]);
});

test('T2 the same leak first seen at 20 GB is noted at sample 23', () => {
  const { marks, notes } = replay(run(60, (i) => sample(i, [vm(), proc(2, (20480 + 108 * i) * MB)])));
  assert.deepStrictEqual(marks, [[23, 'runaway']]);
  assert.strictEqual(notes[0].top[0].rss, 22964 * MB);
});

test('a runaway outside the three largest still has a row', () => {
  const big = [proc(11, 9 * GB), proc(12, 8 * GB), proc(13, 7 * GB)];
  const { notes } = replay(run(24, (i) => sample(i, [...big, proc(2, (512 + 108 * i) * MB)])));
  assert.deepStrictEqual(notes.map((n) => n.top.map((r) => r.label)), [['p11', 'p12', 'p2']]);
});

test('a leak that starts after a drop is shown growing over the samples that met the rule', () => {
  for (const [low, rss] of [[3072, 5556 * MB], [3584, 6068 * MB]]) {
    const { marks, notes } = replay(run(70, (i) => sample(i, [vm(), proc(2, (i < 40 ? 6144 : low + 108 * (i - 40)) * MB, { name: 'leaky' })])));
    assert.deepStrictEqual(marks, [[63, 'runaway']], `drop to ${low} MB`);
    assert.deepStrictEqual(notes[0].top, [
      { label: 'vm', rss: 17 * GB, trend: 'steady' },
      { label: 'leaky', rss, trend: 'grew 2.4 GB in the last 1.9 h' },
    ], `drop to ${low} MB`);
  }
});

test('a process that doubled is shown growing over the whole history held', () => {
  const { notes } = replay(run(61, (i) => sample(i, [proc(2, (512 + 108 * i) * MB)], i === 60 ? { pressure: 'critical' } : {})));
  assert.deepStrictEqual(notes.map((n) => [n.i, n.top[0].trend]), [
    [23, 'grew 2.4 GB in the last 1.9 h'],
    [60, 'grew 6.3 GB in the last 5.0 h'],
  ]);
});

test('T3 a flat process, a short build, one warn sample and a reused pid write nothing', () => {
  assert.deepStrictEqual(replay(run(300, (i) => sample(i, [vm()]))).marks, []);
  assert.deepStrictEqual(replay(run(40, (i) => sample(i, i < 4 ? [vm(), proc(2, 2 * GB * i)] : [vm()]))).marks, []);
  assert.deepStrictEqual(replay(levels(['normal', 'warn', 'normal', 'warn', 'normal'])).marks, []);
  const joined = (start) => run(22, (i) => sample(i, [proc(2, (3072 + 260 * i) * MB, { start: start(i) })]));
  assert.deepStrictEqual(replay(joined(() => 'a')).marks, [[12, 'runaway']], 'ENTER: joined, the sizes are a runaway');
  assert.deepStrictEqual(replay(joined((i) => (i < 11 ? 'a' : 'b'))).marks, []);
});

const EPISODES = [
  { name: 'warn twice', levels: ['warn', 'warn', 'warn', 'warn'], want: [[1, 'pressure']] },
  { name: 'critical first', levels: ['critical', 'critical', 'warn', 'warn', 'critical'], want: [[0, 'critical']] },
  { name: 'warn, warn, critical', levels: ['warn', 'warn', 'critical', 'critical'], want: [[1, 'pressure'], [2, 'critical']] },
];
for (const row of EPISODES) {
  test(`T4 ${row.name}`, () => { assert.deepStrictEqual(replay(levels(row.levels)).marks, row.want); });
}

test('T4 a runaway then warn is one note, a runaway then critical is two', () => {
  const then = (pressure) => replay(run(30, (i) => sample(i, [proc(2, (512 + 108 * i) * MB)], i > 25 ? { pressure } : {}))).marks;
  assert.deepStrictEqual(then('warn'), [[23, 'runaway']]);
  assert.deepStrictEqual(then('critical'), [[23, 'runaway'], [26, 'critical']]);
});

const DOWN = [missed(0), missed(0), undefined];

test('T5 an unavailable sample writes nothing, changes no count and is never healthy', () => {
  assert.deepStrictEqual(replay([...DOWN, ...DOWN, ...DOWN]).marks, []);
  const noted = replay(levels(['critical'])).state;
  const after = (samples) => replay(samples, noted);
  assert.deepStrictEqual(after([...run(5, (i) => sample(1 + i, [vm()])), ...DOWN, sample(9, [vm()], { pressure: 'critical' })]).marks, []);
  assert.deepStrictEqual(after([...run(4, (i) => sample(1 + i, [vm()])), ...DOWN, sample(8, [vm()]), sample(9, [vm()], { pressure: 'critical' })]).marks, []);
  const six = after([sample(1, [vm()]), sample(2, [vm()]), sample(3, [vm()]), ...DOWN, sample(7, [vm()]), sample(8, [vm()]), sample(9, [vm()]),
    sample(10, [vm()], { pressure: 'critical' })]);
  assert.deepStrictEqual(six.marks, [[9, 'critical']]);
  assert.deepStrictEqual(replay([sample(0, [vm()], { pressure: 'warn' }), missed(1), sample(2, [vm()], { pressure: 'warn' })]).marks, [[2, 'pressure']]);
});

test('T5 six healthy samples in a row re-arm, five do not, and a warn in between starts the row again', () => {
  const again = (n) => replay(levels(['warn', 'warn', ...Array(n).fill('normal'), 'warn', 'warn'])).marks;
  assert.deepStrictEqual(again(5), [[1, 'pressure']]);
  assert.deepStrictEqual(again(6), [[1, 'pressure'], [9, 'pressure']]);
  const broken = [...Array(5).fill('normal'), 'warn', ...Array(5).fill('normal')];
  assert.deepStrictEqual(replay(levels(['critical', ...broken, 'critical'])).marks, [[0, 'critical']]);
});

test('T5 a process that still meets the runaway rule holds the re-arm back', () => {
  const { state } = replay(run(60, (i) => sample(i, [proc(2, (512 + 108 * i) * MB)])));
  assert.deepStrictEqual([state.early, state.healthy], [true, 0]);
});

test('T6 a gap of 8 hours counts no growth, writes nothing and is not a healthy sample', () => {
  const late = (i) => ({ at: T0 + i * STEP + (i >= 11 ? 8 * 3600000 : 0) });
  const jumped = run(12, (i) => sample(i, [proc(2, i >= 11 ? 12 * GB : 5 * GB + i * MB)], late(i)));
  assert.deepStrictEqual(replay(jumped.map((s, i) => ({ ...s, at: T0 + i * STEP }))).marks, [[11, 'runaway']], 'ENTER: without the gap it is a runaway');
  assert.deepStrictEqual(replay(jumped).marks, []);
  const noted = replay(levels(['critical'])).state;
  const slept = run(6, (i) => sample(1 + i, [vm()], { at: T0 + (1 + i) * STEP + (i >= 5 ? 8 * 3600000 : 0) }));
  assert.strictEqual(replay(slept, noted).state.escalated, true);
  assert.strictEqual(replay(slept.map((s, i) => ({ ...s, at: T0 + (1 + i) * STEP })), noted).state.escalated, false);
});

test('T6 (h) a warn before an 8-hour gap and one after it are not two in a row, a third is', () => {
  const at = [0, STEP, STEP + 8 * 3600000, 2 * STEP + 8 * 3600000];
  const night = (list) => list.map((pressure, i) => sample(i, [vm()], { pressure, at: T0 + at[i] }));
  assert.deepStrictEqual(replay(night(['normal', 'warn', 'warn', 'warn'])).marks, [[3, 'pressure']]);
  assert.deepStrictEqual(replay(night(['normal', 'warn', null, 'warn'])).marks, []);
  assert.deepStrictEqual(replay(levels(['normal', 'warn', null, 'warn'])).marks, [[3, 'pressure']]);
});

test('(g) a sample without a level still writes the runaway note', () => {
  const { marks, notes } = replay(run(12, (i) => sample(i, [proc(2, (5120 + 500 * i) * MB)], { pressure: null })));
  assert.deepStrictEqual(marks, [[11, 'runaway']]);
  assert.strictEqual(noteBody(notes[0], 'studio').split('\n')[1], 'Physical memory: 48.0 GB. Swap in use: 0 MB. Pressure level: unknown.');
});

test('(g) a sample without a table writes the critical note, says so, and leaves the histories as they were', () => {
  const grown = replay(run(5, (i) => sample(i, [vm(), proc(2, (512 + 108 * i) * MB)]))).state;
  const { notes, state } = replay([sample(5, null, { pressure: 'critical' })], grown);
  assert.deepStrictEqual(notes.map((n) => [n.trigger, n.top]), [['critical', null]]);
  assert.deepStrictEqual(noteBody(notes[0], 'studio').split('\n').slice(1), [
    'Physical memory: 48.0 GB. Swap in use: 0 MB. Pressure level: critical.',
    'The process list could not be read.',
    'Clodex took no action.',
  ]);
  assert.strictEqual(grown.procs.size, 2, 'ENTER: there are histories to keep');
  assert.deepStrictEqual(state.procs, grown.procs);
});

test('(i) under a 2 GB limit a growth of 100 MB writes nothing, one of 140 MB is shown as growth', () => {
  const grow = (mb) => replay(run(24, (i) => sample(i, [proc(2, 300 * MB + Math.round((mb * MB * i) / 23))], { limitBytes: 2 * GB })));
  assert.deepStrictEqual(grow(100).marks, []);
  const { marks, notes } = grow(140);
  assert.deepStrictEqual(marks, [[23, 'runaway']]);
  assert.deepStrictEqual(notes[0].top, [{ label: 'p2', rss: 440 * MB, trend: 'grew 140 MB in the last 1.9 h' }]);
});

test('T7 10,000 samples of 800 changing processes keep at most 64 identities of 72 samples', () => {
  let state = createState({ ownUid: 501 });
  let most = 0;
  let longest = 0;
  const procs = run(800, (k) => proc(k, (300 + k) * MB));
  for (let i = 0; i < 10000; i++) {
    for (let k = i % 8; k < 760; k += 8) procs[k] = proc(1000 + i * 100 + k, (300 + ((k + i) % 700)) * MB);
    state = detect(state, sample(i, procs)).state;
    most = Math.max(most, state.procs.size);
    if (i % 100 === 99) for (const h of state.procs.values()) longest = Math.max(longest, h.length);
  }
  assert.deepStrictEqual([most, longest], [64, 72]);
  assert.deepStrictEqual([LIMITS.MAX_TRACKED, LIMITS.MAX_SAMPLES], [64, 72]);
  assert.ok(Object.isFrozen(LIMITS));
});

test('T8 only the host\'s own processes and known daemons are named, and a name is cleaned and cut', () => {
  const hostile = `/opt/secret-dir/ab\u0007c<${'d'.repeat(80)}`;
  const rows = [
    [{ uid: 501, name: 'mine' }, 'mine'],
    [{ uid: 0, name: 'rootd' }, "another user's process"],
    [{ uid: 0, name: '/System/x/fseventsd' }, 'fseventsd'],
    [{ uid: 501, name: hostile }, 'abc?dddddddddddddddddddddddddddddddddddddddddddd'],
  ];
  for (const [over, label] of rows) {
    const p = proc(98765, 3 * GB, { start: 'Fri Dec 25 23:59:58 2026', ...over });
    const { notes } = replay([sample(0, [p], { pressure: 'critical', swapUsedBytes: 1536 * MB })]);
    assert.deepStrictEqual(notes, [{ i: 0, trigger: 'critical', at: T0, limitBytes: LIMIT, limitKind: 'physical', pressure: 'critical', fill: null, swapUsedBytes: 1536 * MB, platform: 'darwin', top: [{ label, rss: 3 * GB }] }]);
    const body = noteBody(notes[0], 'studio');
    assert.ok(body.includes(`- ${label}: 3.0 GB\n`), body);
    for (const leak of ['98765', '501', '23:59:58', 'secret-dir', '/opt', '/System', 'rootd']) assert.ok(!body.includes(leak), leak);
  }
  const nobody = replay([sample(0, [vm()], { pressure: 'critical' })], createState());
  assert.strictEqual(nobody.notes[0].top[0].label, "another user's process");
});
