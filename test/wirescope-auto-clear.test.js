'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const {
  createWirescopeAutoClear, buildAutoClearDeps, autoClearStateFile,
} = require('../wirescope-auto-clear');

const HOUR = 60 * 60 * 1000;
const T0 = 1_800_000_000_000;

function tmp(t) {
  const dir = mkTmpRoot('clodex-ws-auto-clear-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function rig(t, { dir = tmp(t), settings = {}, probe = async () => ({ product: 'wirescope' }), prune, managed = true, reportedLogDir } = {}) {
  const clock = { t: T0 };
  const calls = { probe: [], prune: [], pruneInfo: [] };
  const logs = [];
  const timers = [];
  const ownLogDir = path.join(dir, 'logs');
  fs.mkdirSync(ownLogDir, { recursive: true });
  const ProxyClient = {
    probe: async (base) => { calls.probe.push(base); return probe(base); },
    pruneInfo: async (...args) => {
      calls.pruneInfo.push(args);
      return { status: 200, json: { ok: true, log_dir: reportedLogDir === undefined ? ownLogDir : reportedLogDir, total_bytes: 1 } };
    },
    prune: async (...args) => {
      calls.prune.push(args);
      return prune ? prune(...args) : { status: 200, json: { ok: true, files_deleted: 7, bytes_reclaimed: 4096, sessions_pruned: 2 } };
    },
  };
  const ac = createWirescopeAutoClear({
    log: { info: (...a) => logs.push(['info', ...a]), warn: (...a) => logs.push(['warn', ...a]) },
    ProxyClient,
    getUiSettings: () => ({ get: () => settings }),
    baseUrl: () => 'http://127.0.0.1:7800',
    isManaged: async () => managed,
    logDir: () => ownLogDir,
    stateFile: autoClearStateFile(dir),
    now: () => clock.t,
    setTimer: (fn, ms) => { const h = { fn, ms }; timers.push(h); return h; },
    clearTimer: (h) => { h.cleared = true; },
  });
  return { ac, clock, calls, logs, timers, dir, settings };
}

test('engine deps: the built object is exactly the seven deps with the state file under userData/wirescope', () => {
  const log = {};
  const ProxyClient = {};
  const getUiSettings = () => null;
  const baseUrl = () => '';
  const isManaged = async () => true;
  const logDir = () => '/ud/wirescope/logs';
  assert.deepStrictEqual(
    buildAutoClearDeps({ log, ProxyClient, getUiSettings, baseUrl, isManaged, logDir, userDataPath: '/ud' }),
    { log, ProxyClient, getUiSettings, baseUrl, isManaged, logDir, stateFile: path.join('/ud', 'wirescope', 'auto-clear.json') });
});

test('engine wires the module through buildAutoClearDeps and starts and stops it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  assert.ok(src.includes("createWirescopeAutoClear(buildAutoClearDeps({ log, ProxyClient, getUiSettings: () => uiSettings, baseUrl: () => wirescope.baseUrl(), isManaged: async () => (await wirescope.status()).state === 'managed', logDir: () => wirescope._dirs().logDir, userDataPath }))"));
  assert.ok(src.includes('  wirescopeAutoClear.start();'));
  assert.ok(src.includes('try { wirescopeAutoClear.stop(); } catch {}'));
});

test('settings:get hands the three auto clear settings to the Preferences dialog', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'ipc-handlers.js'), 'utf8');
  assert.match(src, /^ {6}wirescopeAutoClear: s\.wirescopeAutoClear,$/m);
  assert.match(src, /^ {6}wirescopeBodyAge: s\.wirescopeBodyAge,$/m);
  assert.match(src, /^ {6}wirescopeSessionAge: s\.wirescopeSessionAge,$/m);
});

test('managed gate:an external proxy is never pruned, its managed twin is pruned once', async (t) => {
  const external = rig(t, { managed: false });
  const r1 = await external.ac.tick();
  assert.strictEqual(external.calls.prune.length, 0);
  assert.deepStrictEqual(r1, { ran: false, reason: 'external' });
  assert.strictEqual(external.ac.status().skipped, 'external');
  assert.strictEqual(fs.existsSync(autoClearStateFile(external.dir)), false);
  const twin = rig(t, { managed: true });
  await twin.ac.tick();
  assert.strictEqual(twin.calls.prune.length, 2);
  assert.strictEqual(twin.ac.status().skipped, null);
});

test('log dir check: a proxy reporting another log dir is never pruned; one reporting none relies on the managed check', async (t) => {
  const foreign = rig(t, { reportedLogDir: '/somewhere/else/logs' });
  const r1 = await foreign.ac.tick();
  assert.strictEqual(foreign.calls.pruneInfo.length, 1, 'ENTER: the log dir was asked for');
  assert.strictEqual(foreign.calls.prune.length, 0);
  assert.deepStrictEqual(r1, { ran: false, reason: 'foreign-log-dir' });
  assert.strictEqual(foreign.ac.status().skipped, 'foreign-log-dir');
  assert.strictEqual(fs.existsSync(autoClearStateFile(foreign.dir)), false);
  const silent = rig(t, { reportedLogDir: null });
  await silent.ac.tick();
  assert.strictEqual(silent.calls.prune.length, 2);
  assert.deepStrictEqual(silent.calls.pruneInfo[0], ['http://127.0.0.1:7800', 1800000]);
});

test('ui settings: defaults, the body age carry-over, and invalid ages', (t) => {
  const { initStores } = require('../stores');
  const cases = [
    { raw: {}, auto: true, age: '7d', sessions: '90d' },
    { raw: { wirescopeClearAge: '30d' }, auto: true, age: '7d', sessions: '90d' },
    { raw: { wirescopeClearAge: '180d' }, auto: true, age: '180d', sessions: '90d' },
    { raw: { wirescopeClearAge: '90d' }, auto: true, age: '90d', sessions: '90d' },
    { raw: { wirescopeClearAge: '7d' }, auto: true, age: '7d', sessions: '90d' },
    { raw: { wirescopeBodyAge: '30d', wirescopeClearAge: '180d' }, auto: true, age: '30d', sessions: '90d' },
    { raw: { wirescopeAutoClear: false, wirescopeClearAge: '1h', wirescopeSessionAge: 'never' }, auto: false, age: '7d', sessions: 'never' },
    { raw: { wirescopeAutoClear: 'no', wirescopeBodyAge: 'junk', wirescopeSessionAge: 'junk' }, auto: true, age: '7d', sessions: '90d' },
    { raw: { wirescopeBodyAge: '180d', wirescopeSessionAge: '365d' }, auto: true, age: '180d', sessions: '365d' },
    { raw: { wirescopeSessionAge: '30d' }, auto: true, age: '7d', sessions: '90d' },
  ];
  const dir = tmp(t);
  const { uiSettings } = initStores(dir, { registryDir: path.join(dir, 'run') });
  for (const c of cases) {
    fs.writeFileSync(path.join(dir, 'ui-settings.json'), JSON.stringify(c.raw));
    const s = uiSettings.get();
    assert.deepStrictEqual(
      { auto: s.wirescopeAutoClear, age: s.wirescopeBodyAge, sessions: s.wirescopeSessionAge },
      { auto: c.auto, age: c.age, sessions: c.sessions }, JSON.stringify(c.raw));
  }
});

test('ui settings: a save after a carry-over writes wirescopeBodyAge and drops wirescopeClearAge', (t) => {
  const { initStores } = require('../stores');
  const dir = tmp(t);
  const file = path.join(dir, 'ui-settings.json');
  fs.writeFileSync(file, JSON.stringify({ wirescopeClearAge: '90d' }));
  const { uiSettings } = initStores(dir, { registryDir: path.join(dir, 'run') });
  uiSettings.set({ sidebarWidth: 300 });
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(written.wirescopeBodyAge, '90d');
  assert.strictEqual('wirescopeClearAge' in written, false);
});

test('ui settings: a session age write is kept, a junk one reads the default', (t) => {
  const { initStores } = require('../stores');
  const dir = tmp(t);
  const { uiSettings } = initStores(dir, { registryDir: path.join(dir, 'run') });
  uiSettings.set({ wirescopeSessionAge: '180d' });
  assert.strictEqual(uiSettings.get().wirescopeSessionAge, '180d');
  uiSettings.set({ sidebarWidth: 300 });
  assert.strictEqual(uiSettings.get().wirescopeSessionAge, '180d');
  uiSettings.set({ wirescopeSessionAge: 'junk' });
  assert.strictEqual(uiSettings.get().wirescopeSessionAge, '90d');
});

test('timer: first tick after five minutes, then hourly', async (t) => {
  const r = rig(t, { settings: { wirescopeAutoClear: false } });
  r.ac.start();
  assert.deepStrictEqual(r.timers.map((h) => h.ms), [300000]);
  r.timers[0].fn();
  assert.deepStrictEqual(r.timers.map((h) => h.ms), [300000, 3600000]);
  r.ac.stop();
  assert.strictEqual(r.timers[1].cleared, true);
});

test('a due tick prunes bodies then sessions with the literal argument objects and a 30 minute timeout', async (t) => {
  const r = rig(t);
  await r.ac.tick();
  assert.deepStrictEqual(r.calls.prune, [
    ['http://127.0.0.1:7800', { olderThan: '7d', tier: 'receipts', scope: 'all' }, 1800000],
    ['http://127.0.0.1:7800', { olderThan: '90d', tier: 'full', scope: 'sessions' }, 1800000],
  ]);
  assert.deepStrictEqual(r.ac.readState(), {
    lastSuccessAt: T0, lastAttemptAt: T0, age: '7d', filesDeleted: 7, bytesReclaimed: 4096, error: null,
    sessionAge: '90d', sessionsRemoved: 2, sessionBytesReclaimed: 4096, sessionError: null,
  });
  const info = r.logs.filter((l) => l[0] === 'info' && l[1] === 'wirescope');
  assert.strictEqual(info.length, 1);
  assert.match(info[0][2], /bodies age 7d, .*; sessions age 90d, 2 sessions/);
});

test('session age never: exactly one prune, the body pass', async (t) => {
  const r = rig(t, { settings: { wirescopeSessionAge: 'never' } });
  await r.ac.tick();
  assert.deepStrictEqual(r.calls.prune, [['http://127.0.0.1:7800', { olderThan: '7d', tier: 'receipts', scope: 'all' }, 1800000]]);
  assert.deepStrictEqual(r.ac.readState(), {
    lastSuccessAt: T0, lastAttemptAt: T0, age: '7d', filesDeleted: 7, bytesReclaimed: 4096, error: null,
    sessionAge: 'never', sessionsRemoved: null, sessionBytesReclaimed: null, sessionError: null,
  });
});

test('body pass fails: the session pass is not attempted and lastSuccessAt is unchanged', async (t) => {
  const r = rig(t, { prune: () => ({ status: 500, json: { error: 'boom' } }) });
  await r.ac.tick();
  assert.deepStrictEqual(r.calls.prune.map((c) => c[1].tier), ['receipts']);
  assert.strictEqual(r.ac.readState().lastSuccessAt, null);
  assert.strictEqual(r.ac.readState().error, 'boom');
});

test('session pass fails: its error and the body counts are recorded, lastSuccessAt unchanged, next tick retries both', async (t) => {
  let sessionFails = false;
  const r = rig(t, {
    prune: (base, args) => (args.tier === 'full' && sessionFails
      ? { status: 409, json: { error: 'busy' } }
      : { status: 200, json: { ok: true, files_deleted: 3, bytes_reclaimed: 30, sessions_pruned: 1 } }),
  });
  await r.ac.tick();
  sessionFails = true;
  r.clock.t = T0 + 25 * HOUR;
  await r.ac.tick();
  assert.deepStrictEqual(r.ac.readState(), {
    lastSuccessAt: T0, lastAttemptAt: T0 + 25 * HOUR, age: '7d', filesDeleted: 3, bytesReclaimed: 30, error: null,
    sessionAge: '90d', sessionsRemoved: null, sessionBytesReclaimed: null, sessionError: 'busy',
  });
  assert.strictEqual(r.logs.filter((l) => l[0] === 'warn').length, 1);
  sessionFails = false;
  r.clock.t = T0 + 26 * HOUR;
  await r.ac.tick();
  assert.deepStrictEqual(r.calls.prune.map((c) => c[1].tier), ['receipts', 'full', 'receipts', 'full', 'receipts', 'full']);
  assert.strictEqual(r.ac.readState().sessionError, null);
  assert.strictEqual(r.ac.readState().lastSuccessAt, T0 + 26 * HOUR);
});

test('a v5.242.0 state file reads without error and the session fields are null', (t) => {
  const r = rig(t);
  fs.mkdirSync(path.dirname(autoClearStateFile(r.dir)), { recursive: true });
  fs.writeFileSync(autoClearStateFile(r.dir), JSON.stringify({
    lastSuccessAt: T0, lastAttemptAt: T0, age: '30d', filesDeleted: 5, bytesReclaimed: 50, error: null,
  }));
  assert.deepStrictEqual(r.ac.readState(), {
    lastSuccessAt: T0, lastAttemptAt: T0, age: '30d', filesDeleted: 5, bytesReclaimed: 50, error: null,
    sessionAge: null, sessionsRemoved: null, sessionBytesReclaimed: null, sessionError: null,
  });
});

test('the age is read at tick time', async (t) => {
  const r = rig(t, { settings: { wirescopeBodyAge: '90d' } });
  await r.ac.tick();
  assert.strictEqual(r.calls.prune[0][1].olderThan, '90d');
});

test('24 h gate: no call 23 h after a success, a call at 24 h', async (t) => {
  const r = rig(t);
  await r.ac.tick();
  assert.strictEqual(r.calls.prune.length, 2, 'ENTER: the first run happened');
  r.clock.t = T0 + 23 * HOUR;
  await r.ac.tick();
  assert.strictEqual(r.calls.prune.length, 2);
  assert.strictEqual(r.calls.probe.length, 1);
  r.clock.t = T0 + 24 * HOUR;
  await r.ac.tick();
  assert.strictEqual(r.calls.prune.length, 4);
});

test('setting off: no probe, no call', async (t) => {
  const r = rig(t, { settings: { wirescopeAutoClear: false } });
  await r.ac.tick();
  assert.deepStrictEqual(r.calls, { probe: [], prune: [], pruneInfo: [] });
});

test('single flight: a second tick during an unresolved prune makes no second call', async (t) => {
  const pending = [];
  const r = rig(t, { settings: { wirescopeSessionAge: 'never' }, prune: () => new Promise((res) => { pending.push(res); }) });
  const first = r.ac.tick();
  await new Promise((res) => setImmediate(res));
  assert.strictEqual(r.calls.prune.length, 1, 'ENTER: the first prune is in flight');
  const second = r.ac.tick();
  await new Promise((res) => setImmediate(res));
  const calls = r.calls.prune.length;
  for (const res of pending) res({ status: 200, json: { ok: true, files_deleted: 0, bytes_reclaimed: 0 } });
  await Promise.all([first, second]);
  assert.strictEqual(calls, 1);
});

test('proxy unreachable: no call and the state is unchanged', async (t) => {
  const r = rig(t, { probe: async () => null });
  await r.ac.tick();
  assert.strictEqual(r.calls.probe.length, 1);
  assert.deepStrictEqual(r.calls.prune, []);
  assert.strictEqual(fs.existsSync(autoClearStateFile(r.dir)), false);
});

test('prune fails: error recorded, lastSuccessAt unchanged, next tick retries', async (t) => {
  let fail = false;
  const r = rig(t, { prune: () => (fail ? { status: 401, json: { error: 'unauthorized' } } : { status: 200, json: { ok: true, files_deleted: 1, bytes_reclaimed: 10 } }) });
  await r.ac.tick();
  fail = true;
  r.clock.t = T0 + 25 * HOUR;
  await r.ac.tick();
  assert.deepStrictEqual(r.ac.readState(), {
    lastSuccessAt: T0, lastAttemptAt: T0 + 25 * HOUR, age: '7d', filesDeleted: 1, bytesReclaimed: 10, error: 'unauthorized',
    sessionAge: '90d', sessionsRemoved: 0, sessionBytesReclaimed: 10, sessionError: null,
  });
  assert.strictEqual(r.logs.filter((l) => l[0] === 'warn').length, 1);
  fail = false;
  r.clock.t = T0 + 26 * HOUR;
  await r.ac.tick();
  assert.strictEqual(r.calls.prune.length, 5);
  assert.strictEqual(r.ac.readState().error, null);
});

test('a thrown prune error is recorded', async (t) => {
  const r = rig(t, { prune: async () => { throw new Error('timeout'); } });
  await r.ac.tick();
  assert.strictEqual(r.ac.readState().error, 'timeout');
  assert.strictEqual(r.ac.readState().lastSuccessAt, null);
});

test('state survives a new instance; a corrupt file reads as never run', async (t) => {
  const dir = tmp(t);
  const a = rig(t, { dir });
  await a.ac.tick();
  const b = rig(t, { dir });
  b.clock.t = T0 + HOUR;
  await b.ac.tick();
  assert.deepStrictEqual(b.calls.prune, []);
  assert.strictEqual(b.ac.readState().lastSuccessAt, T0);
  fs.writeFileSync(autoClearStateFile(dir), '{not json');
  const c = rig(t, { dir });
  assert.deepStrictEqual(c.ac.readState(), {
    lastSuccessAt: null, lastAttemptAt: null, age: null, filesDeleted: null, bytesReclaimed: null, error: null,
    sessionAge: null, sessionsRemoved: null, sessionBytesReclaimed: null, sessionError: null,
  });
  await c.ac.tick();
  assert.strictEqual(c.calls.prune.length, 2);
});
