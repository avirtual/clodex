'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { createHostMemoryWatch, createMemoryReader, createState, detect, noteBody } = require('../host-memory-watch');
const { linuxFiles, mapFsp, watchRig } = require('./lib/host-memory-fixtures');

const MB = 1024 * 1024;
const GB = 1024 * MB;
const T0 = Date.UTC(2026, 11, 27, 12, 0, 0);
const STEP = 5 * 60 * 1000;
const MACHINE = 16 * GB;

const APP = { pid: 10, name: 'node', uid: 1001, kb: 307200, start: '1285756' };
const APP_ROW = { pid: 10, start: '1285756', uid: 1001, rss: 314572800, name: 'node' };
const osOf = () => ({ platform: () => 'linux', totalmem: () => MACHINE });

function readerOf(fsp, at = () => T0) {
  const spawned = [];
  return { spawned, read: createMemoryReader({ execFile: (...a) => { spawned.push(a); }, os: osOf(), fsp, now: at }) };
}

async function replay(maps) {
  let state = createState({ ownUid: 1001, platform: 'linux' });
  const out = { samples: [], notes: [], bodies: [], marks: [], spawned: 0 };
  for (const [i, files] of maps.entries()) {
    const { read, spawned } = readerOf(mapFsp(files), () => T0 + i * STEP);
    const sample = await read();
    const r = detect(state, sample);
    state = r.state;
    out.samples.push(sample);
    out.spawned += spawned.length;
    for (const n of r.notes) { out.notes.push(n); out.bodies.push(noteBody(n, 'box').split('\n')); out.marks.push([i, n.trigger]); }
  }
  return { ...out, state };
}

const one = (g, procs = [APP]) => linuxFiles({ groups: { '/': { max: 1000 * MB, swap: 0, ...g } }, procs });
const times = (n, v) => Array.from({ length: n }, () => v);

test('(a) a flat fill of 0.80 writes one pressure note at the second sample and none in the next ten', async () => {
  const { marks, bodies } = await replay(times(12, one({ anon: 800 * MB, kills: 0, local: 0 })));
  assert.deepStrictEqual(marks, [[1, 'pressure']]);
  assert.deepStrictEqual(bodies[0], [
    "Memory warning on box, 2026-12-27 12:05 UTC: anonymous memory occupies 80 % of this memory group's limit.",
    'Memory group limit: 1000 MB. Anonymous memory: 80 % of it; file cache and shared memory are not counted, so the real use is higher. Swap in use: 0 MB.',
    'Processes by resident size:',
    '- node: 300 MB, steady',
    'Resident size counts shared memory, and the largest process is not necessarily the cause.',
    'Clodex took no action.',
  ]);
});

test('(b) a fill of 0.96 at the first sample writes a critical note at once', async () => {
  const { marks, bodies } = await replay([one({ anon: 960 * MB, kills: 0, local: 0 })]);
  assert.deepStrictEqual(marks, [[0, 'critical']]);
  assert.ok(bodies[0][0].endsWith("UTC: anonymous memory occupies 96 % of this memory group's limit."), bodies[0][0]);
});

test('the level changes at exactly 0.75 and 0.95', async () => {
  for (const [anon, want] of [[749, 'normal'], [750, 'warn'], [949, 'warn'], [950, 'critical']]) {
    assert.strictEqual((await readerOf(mapFsp(one({ anon: anon * MB }))).read()).pressure, want, `${anon} of 1000`);
  }
});

const CHILD_LINE = "The kill was in a child group, not among this group's own processes.";

test('(c) a kill in a child group writes a killed note, and a later critical level still writes its own', async () => {
  const low = 300 * MB;
  const { marks, bodies } = await replay([
    one({ anon: low, kills: 0, local: 0 }), one({ anon: low, kills: 1, local: 0 }), one({ anon: 960 * MB, kills: 1, local: 0 }),
  ]);
  assert.deepStrictEqual(marks, [[1, 'killed'], [2, 'critical']]);
  assert.ok(bodies[0][0].endsWith('UTC: the kernel OOM-killed 1 process in this memory group since the last sample.'), bodies[0][0]);
  assert.strictEqual(bodies[0][1], CHILD_LINE);
  assert.ok(!bodies[1].some((l) => /OOM/.test(l)), bodies[1].join('\n'));
});

test('(c) a critical note does not swallow a later kill, and both in one sample are one note', async () => {
  const high = 960 * MB;
  const later = await replay([one({ anon: high, kills: 0, local: 0 }), one({ anon: high, kills: 2, local: 1 })]);
  assert.deepStrictEqual(later.marks, [[0, 'critical'], [1, 'killed']]);
  assert.ok(later.bodies[1][0].endsWith('UTC: the kernel OOM-killed 2 processes in this memory group since the last sample.'));
  assert.ok(!later.bodies[1].includes(CHILD_LINE));
  const both = await replay([one({ anon: 300 * MB, kills: 0, local: 0 }), one({ anon: high, kills: 2, local: 0 }), one({ anon: high, kills: 3, local: 0 })]);
  assert.deepStrictEqual(both.marks, [[1, 'critical']]);
  assert.deepStrictEqual(both.bodies[0].slice(1, 3), ['The kernel OOM-killed 2 processes in this memory group since the last sample.', CHILD_LINE]);
});

test('(d) the first count, a lower count and another scope only set the baseline', async () => {
  const low = 300 * MB;
  const at = (kills) => one({ anon: low, kills, local: kills });
  assert.deepStrictEqual((await replay([at(3), at(1)])).marks, []);
  assert.deepStrictEqual((await replay([at(3), at(1), at(2)])).marks, [[2, 'killed']]);
  const moved = (self, kills) => linuxFiles({ self, groups: { [self]: { max: 1000 * MB, anon: low, kills } }, procs: [{ ...APP, group: self }] });
  assert.deepStrictEqual((await replay([moved('/a', 1), moved('/a', 5)])).marks, [[1, 'killed']], 'ENTER: in one scope the rise is a kill');
  assert.deepStrictEqual((await replay([moved('/a', 1), moved('/b', 5)])).marks, []);
});

test('(d) a child group killed at every sample is one note, which re-arms after six samples without a kill', async () => {
  const at = (kills, anon = 300 * MB) => one({ anon, kills, local: 0 });
  const storm = Array.from({ length: 20 }, (_, i) => at(i));
  assert.deepStrictEqual((await replay(storm)).marks, [[1, 'killed']]);
  assert.deepStrictEqual((await replay([at(0), at(1), ...times(5, at(1)), at(2)])).marks, [[1, 'killed']]);
  assert.deepStrictEqual((await replay([at(0), at(1), ...times(6, at(1)), at(2)])).marks, [[1, 'killed'], [8, 'killed']]);
  const high = 960 * MB;
  assert.deepStrictEqual((await replay([at(0, high), ...storm.slice(1, 8), at(8, high)])).marks, [[0, 'critical'], [1, 'killed'], [8, 'critical']]);
});

test('(e) the tightest limit is the scope, with its own counters and only the processes under it', async () => {
  const files = linuxFiles({
    self: '/pod/app',
    groups: {
      '/': { anon: 9 * GB },
      '/pod': { max: 4 * GB, anon: 3.5 * GB, swap: 5 * MB, kills: 2, local: 1 },
      '/pod/app': { max: 8 * GB, anon: 2 * GB, swap: 1 * MB, kills: 0, local: 0 },
    },
    procs: [
      { ...APP, group: '/pod/app' },
      { ...APP, pid: 11, name: 'in-parent', group: '/pod' },
      { ...APP, pid: 12, name: 'sibling', group: '/pod/db' },
      { ...APP, pid: 13, name: 'lookalike', group: '/pod2' },
      { ...APP, pid: 14, name: 'outside', group: '/' },
      { ...APP, pid: 15, name: 'escaped', group: '/pod/../x' },
    ],
  });
  assert.deepStrictEqual(await readerOf(mapFsp(files)).read(), {
    at: T0, limitBytes: 4294967296, limitKind: 'group', pressure: 'warn', fill: 0.875,
    kills: { scope: '/pod', total: 2, local: 1 }, swapUsedBytes: 5242880,
    procs: [APP_ROW, { ...APP_ROW, pid: 11, name: 'in-parent' }, { ...APP_ROW, pid: 12, name: 'sibling' }],
  });
});

const GROUP = { limitBytes: 1048576000, limitKind: 'group' };
const PHYSICAL = { limitBytes: 17179869184, limitKind: 'physical', pressure: null, fill: null, swapUsedBytes: null };
const FULL = { anon: 300 * MB, kills: 4, local: 1 };
const KILLS = { scope: '/', total: 4, local: 1 };
const EMPTY = { limitBytes: 17179869184, limitKind: 'physical', pressure: null, fill: null, kills: null, swapUsedBytes: null, procs: null };
const without = (key) => { const g = { ...FULL }; delete g[key]; return g; };

const MISSING = [
  { name: 'no 0:: line', after: [false, false, true, 10], files: { ...one(FULL), '/proc/self/cgroup': '12:memory:/old\n' }, want: { ...PHYSICAL, kills: null, procs: [APP_ROW] } },
  { name: 'memory.max is max at every level', after: [false, false, false, 10],
    files: linuxFiles({ self: '/a', groups: { '/': { max: 'max', ...FULL, kills: 9 }, '/a': { max: 'max', ...FULL } }, procs: [APP] }),
    want: { ...PHYSICAL, kills: { ...KILLS, scope: '/a' }, procs: [APP_ROW] } },
  { name: 'no memory.stat', after: [false, false, false, 10], files: one(without('anon')), want: { ...PHYSICAL, kills: KILLS, procs: [APP_ROW] } },
  { name: 'no memory.events', after: [true, true, true, 0], files: one(without('kills')), want: { ...GROUP, pressure: 'normal', fill: 0.3, kills: null, swapUsedBytes: 0, procs: [APP_ROW] } },
  { name: '/proc unreadable', after: [true, true, true, 0], files: { ...one(FULL), '/proc': null }, want: { ...GROUP, pressure: 'normal', fill: 0.3, kills: KILLS, swapUsedBytes: 0, procs: null } },
  { name: 'more than 8192 processes', after: [true, true, true, 0], files: one(FULL), pids: Array.from({ length: 8193 }, (_, i) => String(i + 1)),
    want: { ...GROUP, pressure: 'normal', fill: 0.3, kills: KILLS, swapUsedBytes: 0, procs: null } },
];
for (const row of MISSING) {
  test(`(f) ${row.name}: a partial sample and what ten of them re-arm`, async () => {
    const fsp = mapFsp(row.files, { pids: row.pids });
    const sample = await readerOf(fsp).read();
    assert.deepStrictEqual(sample, { at: T0, ...row.want });
    assert.deepStrictEqual(fsp.reads.filter((p) => p === '/proc/meminfo' || p.startsWith('/proc/pressure')), []);
    let state = { ...createState({ ownUid: 1001, platform: 'linux' }), early: true, escalated: true, killNoted: true };
    for (let i = 0; i < 10; i++) state = detect(state, { ...sample, at: T0 + i * STEP }).state;
    assert.deepStrictEqual([state.early, state.escalated, state.killNoted, state.healthy], row.after);
  });
}

test('(f) ENTER: ten whole samples do re-arm', async () => {
  const sample = await readerOf(mapFsp(one(FULL))).read();
  assert.deepStrictEqual(sample, { at: T0, ...GROUP, pressure: 'normal', fill: 0.3, kills: KILLS, swapUsedBytes: 0, procs: [APP_ROW] });
  let state = { ...createState({ ownUid: 1001, platform: 'linux' }), early: true, escalated: true, killNoted: true };
  for (let i = 0; i < 10; i++) state = detect(state, { ...sample, at: T0 + i * STEP }).state;
  assert.deepStrictEqual([state.early, state.escalated, state.killNoted, state.healthy], [false, false, false, 10]);
});

test('a group path that leaves the root, a file over 64 KB and 8192 processes', async () => {
  const read = (files, over) => readerOf(mapFsp(files, over)).read();
  assert.strictEqual((await read({ ...one(FULL), '/proc/self/cgroup': '0::/../other\n' })).limitKind, 'physical');
  const stat = (n) => `anon 314572800\n${' '.repeat(n - 15)}`;
  assert.strictEqual((await read({ ...one(FULL), '/sys/fs/cgroup/memory.stat': stat(65536) })).fill, 0.3);
  assert.strictEqual((await read({ ...one(FULL), '/sys/fs/cgroup/memory.stat': stat(65537) })).fill, null);
  assert.deepStrictEqual((await read(one(FULL), { pids: Array.from({ length: 8192 }, (_, i) => String(i + 1)) })).procs, [APP_ROW]);
});

test('(j) the reader starts no process, a bracketed name parses, and a vanished process or one without memory is skipped', async () => {
  const files = one(FULL, [
    { pid: 7, name: '(a b) c)', uid: 0, kb: 2048, start: '777' },
    { pid: 8, name: 'kswapd0', uid: 0, start: '8' },
    { pid: 9, name: 'gone', uid: 0, kb: 2048, start: '9' },
    { pid: 11, name: 'gone-early', uid: 0, kb: 2048, start: '11' },
  ]);
  delete files['/proc/9/stat'];
  delete files['/proc/11/status'];
  const r = readerOf(mapFsp(files));
  assert.deepStrictEqual((await r.read()).procs, [{ pid: 7, start: '777', uid: 0, rss: 2097152, name: '?a b? c?' }]);
  assert.deepStrictEqual(r.spawned, []);
});

test('(j) at most 32 files are open at once', async () => {
  const fsp = mapFsp(one(FULL, Array.from({ length: 200 }, (_, i) => ({ ...APP, pid: 100 + i }))));
  let open = 0;
  let most = 0;
  const { readFile } = fsp;
  fsp.readFile = async (p) => {
    open += 1;
    most = Math.max(most, open);
    await new Promise((resolve) => { setImmediate(resolve); });
    open -= 1;
    return readFile(p);
  };
  assert.strictEqual((await readerOf(fsp).read()).procs.length, 200);
  assert.strictEqual(most, 32);
});

test('(j) a read slower than the deadline is a missed sample, and none starts while its files are still open', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fsp = mapFsp(one(FULL));
  const held = [];
  const { readFile } = fsp;
  fsp.readFile = (p) => new Promise((resolve) => { held.push(() => resolve(readFile(p))); });
  const { read } = readerOf(fsp);
  let done = null;
  const first = read().then((s) => { done = s; });
  t.mock.timers.tick(4999);
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.strictEqual(done, null);
  t.mock.timers.tick(1);
  await first;
  assert.deepStrictEqual(done, { at: T0, ...EMPTY });
  assert.deepStrictEqual(await read(), { at: T0, ...EMPTY });
  assert.strictEqual(held.length, 1);
  held[0]();
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepStrictEqual(fsp.reads, ['/proc/self/cgroup'], 'the late read goes no further');
  fsp.readFile = readFile;
  assert.strictEqual((await read()).fill, 0.3);
});

function linuxRig(files, over = {}) {
  const fsp = mapFsp(files);
  const r = watchRig({ platform: 'linux', over: { fsp, ...over } });
  r.fsp = fsp;
  return r;
}
const FOREIGN = [{ pid: 98765, name: 'secretjob', uid: 0, kb: 3145728, start: '1' }, { pid: 2, name: 'systemd-journal', uid: 0, kb: 2097152, start: '2' }, { ...APP, uid: 501 }];

test('(k) no Linux wording speaks of pressure or room left, and only the inbox note names a process', async () => {
  const noLimit = (kills) => linuxFiles({ groups: { '/': { max: 'max', kills } }, procs: FOREIGN });
  const cases = [
    [one({ anon: 300 * MB, kills: 0 }, FOREIGN), one({ anon: 960 * MB, kills: 1 }, FOREIGN), 1],
    [noLimit(0), noLimit(1), 1],
    [one({ anon: 300 * MB, kills: 0 }, FOREIGN), { ...one({ anon: 960 * MB, kills: 2, local: 0 }, FOREIGN), '/proc': null }, 1],
  ];
  const names = [];
  for (const [before, after, notes] of cases) {
    const r = linuxRig(before);
    createHostMemoryWatch(r.deps).start();
    await r.tick();
    r.fsp.files = after;
    await r.tick();
    assert.deepStrictEqual([r.notes.length, r.osNotes.length, r.calls.length], [notes, notes, 0]);
    const outside = [...r.osNotes.map((n) => n.body), ...r.lines];
    for (const text of [...r.notes.map((n) => n.body), ...outside]) assert.doesNotMatch(text, /pressure|remain|98765|secretjob|cgroup/i);
    for (const text of outside) assert.doesNotMatch(text, /node|systemd/);
    names.push(r.notes[0].body.split('\n').filter((l) => l.startsWith('- ')));
  }
  const rows = ["- another user's process: 3.0 GB, steady", '- systemd-journal: 2.0 GB, steady', '- node: 300 MB, steady'];
  assert.deepStrictEqual(names, [rows, rows, []]);
  const early = await replay(times(2, one({ anon: 800 * MB }, FOREIGN)));
  assert.strictEqual(early.bodies.length, 1);
  assert.doesNotMatch(early.bodies.join('\n'), /pressure|remain/i);
});

test('(k) a node without a limit says so in its note', async () => {
  const grow = Array.from({ length: 12 }, (_, i) => linuxFiles({ groups: { '/': { max: 'max', kills: 0 } }, procs: [{ ...APP, kb: 2097152 + i * 204800 }] }));
  const { marks, bodies } = await replay(grow);
  assert.deepStrictEqual(marks, [[11, 'runaway']]);
  assert.deepStrictEqual(bodies[0].slice(0, 2), [
    'Memory warning on box, 2026-12-27 12:55 UTC: one process keeps growing.',
    'Machine memory: 16.0 GB. No memory limit was found for this node, so no fill level is read. Swap in use: unknown.',
  ]);
});

test('the watch says once per start which readings the node has, at its first sample that has any', async () => {
  const rows = [
    [one({ anon: 1 }), 'info memory memory watch: group limit'],
    [linuxFiles({ groups: { '/': { max: 'max' } }, procs: [APP] }), 'info memory memory watch: no limit found: growth check and kill notice only'],
  ];
  for (const [files, line] of rows) {
    const r = linuxRig({ '/proc': null });
    const w = createHostMemoryWatch(r.deps);
    w.start();
    await r.tick();
    assert.deepStrictEqual(r.lines, []);
    r.fsp.files = files;
    await r.tick();
    await r.tick();
    assert.deepStrictEqual(r.lines, [line]);
    w.stop();
    w.start();
    await r.tick();
    assert.deepStrictEqual(r.lines, [line, line]);
  }
});

test('a kill note the store could not write is written at the next tick, and a stored one is not repeated', async () => {
  const kept = [];
  let refuse = null;
  const addNote = (n) => { if (refuse && refuse.test(n.body)) throw new Error('disk full'); kept.push(n.body.split('\n')[0].split('UTC: ')[1]); };
  const KILLED = 'the kernel OOM-killed 1 process in this memory group since the last sample.';
  const r = linuxRig(one({ anon: 300 * MB, kills: 0 }), { addNote });
  createHostMemoryWatch(r.deps).start();
  await r.tick();
  r.fsp.files = one({ anon: 300 * MB, kills: 1 });
  refuse = /OOM/;
  await r.tick();
  assert.deepStrictEqual(kept, []);
  refuse = null;
  await r.tick();
  await r.tick();
  assert.deepStrictEqual(kept, [KILLED]);
});

const unlimited = (kills, procs = [APP]) => linuxFiles({ groups: { '/': { max: 'max', ...(kills === null ? {} : { kills }) } }, procs });
const ramp = (pid, step) => ({ ...APP, pid, kb: 2097152 + step * 204800 });

test('(rearm a) without a limit, six samples with no rule met re-arm the growth note and five do not', async () => {
  const grown = (secondFrom) => Array.from({ length: secondFrom + 12 }, (_, i) => unlimited(0, [
    APP, ...(i < 12 ? [ramp(20, i)] : []), ...(i >= secondFrom ? [ramp(30, i - secondFrom)] : []),
  ]));
  assert.deepStrictEqual((await replay(grown(6))).marks, [[11, 'runaway']]);
  assert.deepStrictEqual((await replay(grown(7))).marks, [[11, 'runaway'], [18, 'runaway']]);
});

test('(rearm b) without a limit, six samples with a kill counter and no rise re-arm the kill note', async () => {
  const run = async (quiet) => (await replay([0, 1, ...quiet, 2].map((kills) => unlimited(kills)))).marks;
  assert.deepStrictEqual(await run([1, 1, 1, 1, 1, 1]), [[1, 'killed'], [8, 'killed']]);
  assert.deepStrictEqual(await run([1, 1, 1, null, 1, 1]), [[1, 'killed']]);
});

test('(rearm c) a sample of another limit kind sets both counts back to zero', async () => {
  const physical = await readerOf(mapFsp(unlimited(0))).read();
  const group = await readerOf(mapFsp(one({ anon: 300 * MB, kills: 0 }))).read();
  let state = createState({ ownUid: 1001, platform: 'linux' });
  const counts = [physical, physical, physical, group, physical, physical].map((sample, i) => {
    state = detect(state, { ...sample, at: T0 + i * STEP }).state;
    return [sample.limitKind, state.healthy, state.killFree];
  });
  assert.deepStrictEqual(counts, [
    ['physical', 1, 1], ['physical', 2, 2], ['physical', 3, 3], ['group', 0, 0], ['physical', 0, 0], ['physical', 1, 1],
  ]);
});

test('(rearm d) on macOS a sample without a level never re-arms', () => {
  let state = { ...createState({ ownUid: 1001 }), early: true, escalated: true };
  const sample = { limitBytes: 17179869184, limitKind: 'physical', pressure: null, fill: null, kills: null, swapUsedBytes: 0, procs: [APP_ROW] };
  for (let i = 0; i < 10; i++) state = detect(state, { ...sample, at: T0 + i * STEP }).state;
  assert.deepStrictEqual([state.early, state.escalated, state.healthy], [true, true, 0]);
});

test('(uid) a uid without a passwd entry still names its own processes', { skip: !process.getuid }, async () => {
  const uid = process.getuid();
  const procs = [{ ...APP, name: 'mine', uid }, { ...APP, pid: 11, name: 'theirs', uid: uid + 1, kb: 204800 }];
  const userInfo = () => { throw new Error('uv_os_get_passwd returned ENOENT'); };
  const r = linuxRig(one({ anon: 960 * MB }, procs), { os: { platform: () => 'linux', totalmem: () => MACHINE, userInfo } });
  createHostMemoryWatch(r.deps).start();
  await r.tick();
  assert.deepStrictEqual(r.notes[0].body.split('\n').filter((l) => l.startsWith('- ')), ['- mine: 300 MB', "- another user's process: 200 MB"]);
});

test('a kill note refused beside a stored pressure note comes alone at the next tick', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  const kept = [];
  let refuse = null;
  const addNote = (n) => { if (refuse && refuse.test(n.body)) throw new Error('disk full'); kept.push(n.body.split('\n')[0].split('UTC: ')[1]); };
  const PRESSURE = "anonymous memory occupies 80 % of this memory group's limit.";
  const KILLED = 'the kernel OOM-killed 1 process in this memory group since the last sample.';
  const r = linuxRig(one({ anon: 800 * MB, kills: 0 }), { addNote });
  createHostMemoryWatch(r.deps).start();
  const later = async () => { t.mock.timers.tick(STEP); await r.tick(); };
  await later();
  r.fsp.files = one({ anon: 800 * MB, kills: 1 });
  refuse = /OOM/;
  await later();
  assert.deepStrictEqual(kept, [PRESSURE]);
  refuse = null;
  await later();
  assert.deepStrictEqual(kept, [PRESSURE, KILLED]);
  await later();
  assert.deepStrictEqual(kept, [PRESSURE, KILLED]);
});
