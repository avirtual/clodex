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

test('settings:get hands both auto clear settings to the Preferences dialog', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'ipc-handlers.js'), 'utf8');
  assert.match(src, /^ {6}wirescopeAutoClear: s\.wirescopeAutoClear,$/m);
  assert.match(src, /^ {6}wirescopeClearAge: s\.wirescopeClearAge,$/m);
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
  assert.strictEqual(twin.calls.prune.length, 1);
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
  assert.strictEqual(silent.calls.prune.length, 1);
  assert.deepStrictEqual(silent.calls.pruneInfo[0], ['http://127.0.0.1:7800', 1800000]);
});

test('ui settings: defaults, stored false, and invalid ages', (t) => {
  const { initStores } = require('../stores');
  const cases = [
    { raw: {}, auto: true, age: '30d' },
    { raw: { wirescopeAutoClear: false }, auto: false, age: '30d' },
    { raw: { wirescopeAutoClear: 'no' }, auto: true, age: '30d' },
    { raw: { wirescopeClearAge: '1h' }, auto: true, age: '30d' },
    { raw: { wirescopeClearAge: 'junk' }, auto: true, age: '30d' },
    { raw: { wirescopeClearAge: '7d' }, auto: true, age: '7d' },
  ];
  for (const c of cases) {
    const dir = tmp(t);
    fs.writeFileSync(path.join(dir, 'ui-settings.json'), JSON.stringify(c.raw));
    const { uiSettings } = initStores(dir, { registryDir: path.join(dir, 'run') });
    const s = uiSettings.get();
    assert.deepStrictEqual({ auto: s.wirescopeAutoClear, age: s.wirescopeClearAge }, { auto: c.auto, age: c.age }, JSON.stringify(c.raw));
  }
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

test('a due tick prunes once with the literal argument object and a 30 minute timeout', async (t) => {
  const r = rig(t);
  await r.ac.tick();
  assert.deepStrictEqual(r.calls.prune, [['http://127.0.0.1:7800', { olderThan: '30d', tier: 'receipts', scope: 'all' }, 1800000]]);
  assert.ok(!('dryRun' in r.calls.prune[0][1]));
  assert.deepStrictEqual(r.ac.readState(), {
    lastSuccessAt: T0, lastAttemptAt: T0, age: '30d', filesDeleted: 7, bytesReclaimed: 4096, error: null,
  });
  assert.strictEqual(r.logs.filter((l) => l[0] === 'info' && l[1] === 'wirescope').length, 1);
});

test('the age is read at tick time', async (t) => {
  const r = rig(t, { settings: { wirescopeClearAge: '90d' } });
  await r.ac.tick();
  assert.strictEqual(r.calls.prune[0][1].olderThan, '90d');
});

test('24 h gate: no call 23 h after a success, a call at 24 h', async (t) => {
  const r = rig(t);
  await r.ac.tick();
  assert.strictEqual(r.calls.prune.length, 1, 'ENTER: the first run happened');
  r.clock.t = T0 + 23 * HOUR;
  await r.ac.tick();
  assert.strictEqual(r.calls.prune.length, 1);
  assert.strictEqual(r.calls.probe.length, 1);
  r.clock.t = T0 + 24 * HOUR;
  await r.ac.tick();
  assert.strictEqual(r.calls.prune.length, 2);
});

test('setting off: no probe, no call', async (t) => {
  const r = rig(t, { settings: { wirescopeAutoClear: false } });
  await r.ac.tick();
  assert.deepStrictEqual(r.calls, { probe: [], prune: [], pruneInfo: [] });
});

test('single flight: a second tick during an unresolved prune makes no second call', async (t) => {
  const pending = [];
  const r = rig(t, { prune: () => new Promise((res) => { pending.push(res); }) });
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
    lastSuccessAt: T0, lastAttemptAt: T0 + 25 * HOUR, age: '30d', filesDeleted: 1, bytesReclaimed: 10, error: 'unauthorized',
  });
  assert.strictEqual(r.logs.filter((l) => l[0] === 'warn').length, 1);
  fail = false;
  r.clock.t = T0 + 26 * HOUR;
  await r.ac.tick();
  assert.strictEqual(r.calls.prune.length, 3);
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
  });
  await c.ac.tick();
  assert.strictEqual(c.calls.prune.length, 1);
});
