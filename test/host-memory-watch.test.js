'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHostMemoryWatch, createMemoryReader } = require('../host-memory-watch');
const { initStores } = require('../stores');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { GB, PS, SYSCTL, watchRig } = require('./lib/host-memory-fixtures');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const AT = Date.UTC(2026, 11, 27, 12, 0, 0);

function reader(out, platform = 'darwin') {
  const calls = [];
  const execFile = (cmd, args, opts, cb) => {
    calls.push({ cmd, args, opts });
    const v = out[cmd];
    if (v instanceof Error) cb(v, '', ''); else cb(null, v, '');
  };
  return { calls, read: createMemoryReader({ execFile, os: { platform: () => platform, totalmem: () => 48 * GB }, now: () => AT }) };
}

test('T9 the two commands become one sample, and an unparsable line is skipped', async () => {
  const r = reader({ sysctl: SYSCTL(2), ps: `${PS}  garbage line\n 99 0 12\n` });
  assert.deepStrictEqual(await r.read(), {
    at: AT, limitBytes: 51539607552, limitKind: 'physical', pressure: 'warn', fill: null, kills: null, swapUsedBytes: 1611137024,
    procs: [
      { pid: 612, start: 'Sat Dec 26 08:00:01 2026', uid: 0, rss: 18253611008, name: 'vmhost' },
      { pid: 4711, start: 'Sun Dec 27 09:15:30 2026', uid: 501, rss: 3221225472, name: 'Leaky App' },
    ],
  });
  const opts = { timeout: 5000, maxBuffer: 1048576, env: { LC_ALL: 'C', TZ: 'UTC', PATH: '/bin:/usr/bin:/usr/sbin:/sbin' } };
  assert.deepStrictEqual(r.calls, [
    { cmd: 'sysctl', args: ['-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage'], opts },
    { cmd: 'ps', args: ['-axo', 'pid=,uid=,rss=,lstart=,comm='], opts },
  ]);
});

test('T9 pressure levels, an unknown level and missing swap text', async () => {
  for (const [level, want] of [['1', 'normal'], ['2', 'warn'], ['4', 'critical'], ['3', null], ['', null]]) {
    const s = await reader({ sysctl: `${level}\n`, ps: PS }).read();
    assert.deepStrictEqual([s.procs.length, s.pressure, s.swapUsedBytes], [2, want, null], `level ${level}`);
  }
});

test('T9 (g) a timeout, an error or an empty table costs its own reading only, and other platforms have no reader', async () => {
  const late = Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' });
  const base = { at: AT, limitBytes: 51539607552, limitKind: 'physical', fill: null, kills: null };
  const level = { ...base, pressure: 'normal', swapUsedBytes: 1611137024, procs: null };
  assert.deepStrictEqual(await reader({ sysctl: SYSCTL(1), ps: late }).read(), level);
  assert.deepStrictEqual(await reader({ sysctl: SYSCTL(1), ps: '' }).read(), level);
  assert.deepStrictEqual(await reader({ sysctl: late, ps: PS }).read(), {
    ...base, pressure: null, swapUsedBytes: null,
    procs: [
      { pid: 612, start: 'Sat Dec 26 08:00:01 2026', uid: 0, rss: 18253611008, name: 'vmhost' },
      { pid: 4711, start: 'Sun Dec 27 09:15:30 2026', uid: 501, rss: 3221225472, name: 'Leaky App' },
    ],
  });
  assert.deepStrictEqual(await reader({ sysctl: late, ps: late }).read(), { ...base, pressure: null, swapUsedBytes: null, procs: null });
  assert.strictEqual(reader({}, 'win32').read, null);
});

test('T9 (j) the module makes no synchronous call and takes no fs of its own', () => {
  const src = read('host-memory-watch.js');
  assert.ok(src.includes('execFile('), 'ENTER: the module runs its commands');
  assert.ok(!src.includes('Sync('));
  assert.ok(!/require\('(node:)?fs/.test(src));
});

test('T10 the first sample is 60 s after start, later ones every 5 minutes, on timers that hold no process open', async () => {
  const r = watchRig({ level: 1 });
  const w = createHostMemoryWatch(r.deps);
  w.start();
  w.start();
  assert.deepStrictEqual(r.timers.map((t) => t.ms), [60000]);
  await r.tick();
  await r.tick();
  assert.deepStrictEqual(r.timers.map((t) => [t.ms, t.unrefs]), [[60000, 1], [300000, 1], [300000, 1]]);
  assert.strictEqual(r.calls.length, 4);
  w.stop();
  assert.deepStrictEqual(r.cleared, [r.timers[2]]);
});

test('T10 a tick returns before the read does, and a tick during a read starts no second one', async () => {
  const r = watchRig({ hold: true });
  createHostMemoryWatch(r.deps).start();
  r.fire();
  assert.deepStrictEqual([r.calls.length, r.notes.length], [2, 0]);
  await r.tick();
  assert.deepStrictEqual([r.calls.length, r.timers.length], [2, 3]);
  for (const done of r.held.splice(0)) done();
  await r.settle();
  assert.strictEqual(r.notes.length, 1);
  await r.tick();
  assert.strictEqual(r.calls.length, 4);
});

test('T10 with the switch off nothing is read, and it is read again at each tick', async () => {
  const r = watchRig();
  createHostMemoryWatch(r.deps).start();
  r.on = false;
  await r.tick();
  assert.deepStrictEqual([r.calls.length, r.notes.length], [0, 0]);
  r.on = true;
  await r.tick();
  assert.deepStrictEqual([r.calls.length, r.notes.length], [2, 1]);
});

test('T10 a read that ends after shutdown or after the switch went off writes nothing', async () => {
  for (const end of [(r, w) => w.stop(), (r) => { r.on = false; }]) {
    const r = watchRig({ hold: true });
    const w = createHostMemoryWatch(r.deps);
    w.start();
    r.fire();
    end(r, w);
    for (const done of r.held) done();
    await r.settle();
    assert.deepStrictEqual([r.held.length, r.notes.length, r.osNotes.length], [2, 0, 0]);
  }
});

test('T10 the inbox note names the process, the OS notification and the log line do not', async () => {
  const r = watchRig();
  createHostMemoryWatch(r.deps).start();
  await r.tick();
  const [{ body, ...rest }] = r.notes;
  assert.deepStrictEqual(rest, { from: 'Clodex (app)', author: 'host', kind: 'memory', ask: false });
  assert.match(body.split('\n')[0], /^Memory warning on studio, \d{4}-\d\d-\d\d \d\d:\d\d UTC: the system reports critical memory pressure\.$/);
  assert.deepStrictEqual(body.split('\n').slice(1), [
    'Physical memory: 48.0 GB. Swap in use: 1.5 GB. Pressure level: critical.',
    'Processes by resident size:',
    "- another user's process: 17.0 GB",
    '- Leaky App: 3.0 GB',
    'Resident size counts shared memory, and the largest process is not necessarily the cause.',
    'Clodex took no action.',
  ]);
  assert.deepStrictEqual(r.osNotes, [{ title: 'Clodex', body: 'Memory warning: the system reports critical memory pressure. Details are in Requests.', silent: false }]);
  assert.deepStrictEqual(r.lines, ['warn memory the system reports critical memory pressure; largest processes 17.0 GB, 3.0 GB']);
});

test('T10 a note the store could not write is written at the next tick', async () => {
  let fail = true;
  const kept = [];
  const r = watchRig({ over: { addNote: (n) => { if (fail) throw new Error('disk full'); kept.push(n); } } });
  createHostMemoryWatch(r.deps).start();
  await r.tick();
  assert.deepStrictEqual([kept.length, r.osNotes.length], [0, 0]);
  assert.deepStrictEqual(r.lines, ['warn memory memory sample failed: disk full']);
  fail = false;
  await r.tick();
  await r.tick();
  assert.deepStrictEqual([kept.length, r.osNotes.length], [1, 1]);
});

test('on another platform the watch starts no timer and says so once', () => {
  const r = watchRig({ platform: 'win32' });
  createHostMemoryWatch(r.deps).start();
  assert.deepStrictEqual([r.timers, r.calls, r.lines], [[], [], ['info memory memory watch: not available on win32']]);
});

test('T11 engine.js hands the watch exactly these deps, starts it once and stops it in shutdown', () => {
  const { createHostMemory } = require('./lib/engine-isolation');
  const added = [];
  const notifyOS = () => {};
  const nodeName = () => 'studio';
  const log = { info() {}, warn() {} };
  let on = true;
  const deps = createHostMemory({ notifications: { add: (n) => added.push(n) }, notifyOS, uiSettings: { get: () => ({ memoryWatch: on }) }, log, nodeName, create: (d) => d });
  assert.deepStrictEqual(Object.keys(deps), ['addNote', 'notifyOS', 'enabled', 'log', 'nodeName', 'execFile', 'os', 'fsp', 'setTimer', 'clearTimer']);
  assert.deepStrictEqual([deps.notifyOS, deps.log, deps.nodeName, deps.execFile, deps.os, deps.fsp], [notifyOS, log, nodeName, require('node:child_process').execFile, os, require('node:fs').promises]);
  assert.strictEqual(deps.enabled(), true);
  on = false;
  assert.strictEqual(deps.enabled(), false);
  deps.addNote({ body: 'x' });
  assert.deepStrictEqual(added, [{ body: 'x' }]);
  const src = read('engine.js');
  const at = src.indexOf('  function shutdown() {');
  assert.ok(src.slice(at, src.indexOf('\n  }\n', at)).includes('try { hostMemory.stop(); } catch {}'));
  assert.strictEqual(src.split('  const hostMemory = createHostMemory({ notifications, notifyOS, uiSettings, log, nodeName: () => SELF_LABEL });\n  hostMemory.start();\n').length - 1, 1);
});

function openSettings(dir) {
  return initStores(dir, { log: { info() {}, error() {} }, registryDir: path.join(dir, 'registry'), resourcesDir: path.join(dir, '__no_seed__') }).uiSettings;
}

test('memoryWatch: absent is on, off survives a reload and an unrelated save, junk keeps what was set', () => {
  const dir = mkTmpRoot('clodex-memwatch-');
  assert.strictEqual(openSettings(dir).get().memoryWatch, true);
  openSettings(dir).set({ memoryWatch: false });
  openSettings(dir).set({ discoverOnStartup: true });
  openSettings(dir).set({ memoryWatch: 'yes' });
  assert.strictEqual(openSettings(dir).get().memoryWatch, false);
  openSettings(dir).set({ memoryWatch: true });
  assert.strictEqual(openSettings(dir).get().memoryWatch, true);
});

test('the Preferences row is in the dialog of the app and of a node\'s web page', () => {
  assert.match(read('ipc-handlers.js'), /^ {6}memoryWatch: s\.memoryWatch,$/m);
  const row = /<input type="checkbox" id="prefs-memory-watch">\s*<span>Warn me when this machine runs low on memory or one process keeps growing<\/span>/;
  assert.match(read('renderer/index.html'), row);
  const src = read('renderer/renderer.js');
  assert.ok(src.includes("const prefsMemoryWatch = document.getElementById('prefs-memory-watch');"));
  assert.ok(src.includes('if (prefsMemoryWatch) prefsMemoryWatch.checked = s.memoryWatch !== false;'));
  assert.ok(src.includes('...(prefsMemoryWatch ? { memoryWatch: prefsMemoryWatch.checked } : {}),'));
  assert.ok(!read('renderer/lib/prefs-gate.js').includes('memoryWatch'));
  const bundle = read('web-dist/index.html');
  assert.match(bundle, row);
  assert.match(bundle, /memoryWatch: prefsMemoryWatch\.checked/);
});
