'use strict';
// session-forget-ipc.test.js — the `session:forget` handler (the failed-tab
// "forget" button) and the spawner-hint row it must drop on the way out (t158).
//
// Forget is a RECORD-DROPPER: after it runs, the seat's proxy route id is
// unknowable, and the hint table has no TTL — so a row not cleared here is
// permanent. The handler runs on a dead/failed entry with no live session, which
// is why the clear reads `spawnerHintSet` back off the record rather than off a
// session object like kill() does.
//
// Driven through the REAL SessionManager.clearHintForRecord, not a stub: a fake
// manager would pin that the handler calls something, which is the half of this
// that cannot break silently. The half that can is the record derivation.

const { test } = require('node:test');
const assert = require('node:assert');
const { registerIpcHandlers } = require('../ipc-handlers');
const { createSessionManager } = require('../session-manager');
const { resolveProxyBase } = require('../statusline');

function fixture(entries = [], extraDeps = {}, ipcDeps = {}) {
  const hints = [];
  const order = [];
  const store = [...entries];
  const persistence = {
    list: () => store,
    get: (n) => store.find((e) => e.name === n) || null,
    remove: (n) => {
      order.push('remove');
      const i = store.findIndex((e) => e.name === n);
      if (i >= 0) store.splice(i, 1);
    },
  };
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    getPersistence: () => persistence,
    getUiSettings: () => ({ get: () => ({ proxyEnabled: true, proxyUrl: 'http://127.0.0.1:7811' }) }),
    resolveProxyBase,
    ProxyClient: {
      spawnerHint: (base, agent, opts) => {
        hints.push({ base, agent, opts });
        order.push('hint');
        return Promise.resolve({});
      },
    },
    log: { info() {}, warn() {}, error() {}, debug() {} },
    ...extraDeps,
  });
  const handlers = new Map();
  const manager = new SessionManager();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    manager,
    persistence,
    log: { info() {}, error() {}, debug() {} },
    ...ipcDeps,
  });
  return { forget: (name) => handlers.get('session:forget')(null, name), hints, order, persistence, manager };
}

test('session:forget clears the seat\'s hint row BEFORE dropping the record that names the route', () => {
  const { forget, hints, order, persistence } = fixture([
    { name: 'seat', proxy: null, proxyAgent: 'clodex-seat-rt', spawnerHintSet: true },
  ]);
  assert.strictEqual(forget('seat'), true);
  assert.deepStrictEqual(hints, [{
    base: 'http://127.0.0.1:7811', agent: 'clodex-seat-rt', opts: { clear: true },
  }]);
  // Ordering is load-bearing, not incidental: the record IS the source of the
  // route id, so a clear after the remove would read null and post nothing.
  assert.deepStrictEqual(order, ['hint', 'remove']);
  assert.strictEqual(persistence.get('seat'), null, 'and the entry is still forgotten');
});

// t152's rule — "clear only what this seat set" — has to hold here too. Inferring
// the clear from the record alone would wipe an override an operator set
// out-of-band through /_hint, which is documented pre-launch arm config.
test('session:forget posts NOTHING for a seat that never set an override', () => {
  const { forget, hints, order } = fixture([
    { name: 'seat', proxy: null, proxyAgent: 'clodex-seat-rt' },
  ]);
  forget('seat');
  assert.deepStrictEqual(hints, []);
  assert.deepStrictEqual(order, ['remove'], 'the forget itself is unaffected');
});

test('session:forget survives a record that is absent, unrouted, or route-less', () => {
  for (const [label, entry] of [
    ['no record at all (double-forget)', null],
    ['never routed (proxy:false) — a null base addresses nothing', { name: 'seat', proxy: false, proxyAgent: 'clodex-seat-rt', spawnerHintSet: true }],
    ['no proxyAgent (a bash seat mints none)', { name: 'seat', proxy: null, spawnerHintSet: true }],
  ]) {
    const { forget, hints } = fixture(entry ? [entry] : []);
    assert.strictEqual(forget('seat'), true, `${label} → the handler still succeeds`);
    assert.deepStrictEqual(hints, [], `${label} → and posts nothing`);
  }
});

test('a hint failure never fails the forget (sync throw and rejected promise both)', async () => {
  for (const [label, spawnerHint] of [
    ['sync throw', () => { throw new Error('proxy exploded'); }],
    ['rejected promise', () => Promise.reject(new Error('timeout'))],
  ]) {
    const hints = [];
    const store = [{ name: 'seat', proxy: null, proxyAgent: 'clodex-seat-rt', spawnerHintSet: true }];
    const persistence = {
      list: () => store,
      get: (n) => store.find((e) => e.name === n) || null,
      remove: (n) => { const i = store.findIndex((e) => e.name === n); if (i >= 0) store.splice(i, 1); },
    };
    const SessionManager = createSessionManager({
      knownSkillNames: () => [],
      getPersistence: () => persistence,
      getUiSettings: () => ({ get: () => ({ proxyEnabled: true, proxyUrl: 'http://127.0.0.1:7811' }) }),
      resolveProxyBase,
      ProxyClient: { spawnerHint },
      log: { info() {}, warn: (_s, m) => hints.push(m), error() {}, debug() {} },
    });
    const handlers = new Map();
    registerIpcHandlers({
      handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => handlers.set(ch, fn),
      manager: new SessionManager(), persistence, log: { info() {}, error() {}, debug() {} },
    });
    assert.strictEqual(handlers.get('session:forget')(null, 'seat'), true,
      `${label} → the forget still succeeds`);
    assert.strictEqual(persistence.get('seat'), null, `${label} → the record is still dropped`);
  }
  // An uncaught rejection would not fail an assertion above — it would kill the
  // test PROCESS on the next tick. Give it that tick.
  await new Promise((r) => setImmediate(r));
});

function seatRoot() {
  const fs = require('node:fs');
  const path = require('node:path');
  const { mkTmpRoot } = require('./lib/tmp-roots');
  const root = mkTmpRoot('clx-forget-seat-');
  const seat = (n) => path.join(root, 'sessions', n);
  const plant = (n, files) => {
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(seat(n), f)), { recursive: true });
      fs.writeFileSync(path.join(seat(n), f), 'x');
    }
  };
  return { fs, path, root, seat, plant, deps: { REGISTRY_DIR: root, fs } };
}

test('session:forget of an assistant record removes its seat dir: client-token, brief.md and memory go', () => {
  const r = seatRoot();
  r.plant('asst', ['client-token', 'brief.md', 'memory/unit.md']);
  const { forget, persistence } = fixture([{ name: 'asst', class: 'assistant', proxy: false }], r.deps);
  assert.ok(r.fs.existsSync(r.path.join(r.seat('asst'), 'memory', 'unit.md')), 'ENTER: the seat dir holds memory');
  assert.strictEqual(forget('asst'), true);
  assert.strictEqual(persistence.get('asst'), null);
  assert.strictEqual(r.fs.existsSync(r.seat('asst')), false);
});

test('session:forget of a plain record unlinks only its client-token; the seat dir keeps its other files', () => {
  const r = seatRoot();
  r.plant('plain', ['client-token', 'brief.md', 'memory/unit.md']);
  const { forget } = fixture([{ name: 'plain', type: 'claude', proxy: false }], r.deps);
  assert.strictEqual(forget('plain'), true);
  assert.deepStrictEqual(r.fs.readdirSync(r.seat('plain')).sort(), ['brief.md', 'memory']);
});

test('purgeWorkspace removes an assistant record\'s seat dir and a plain record\'s client-token only', async () => {
  const r = seatRoot();
  r.plant('asst', ['client-token', 'brief.md', 'memory/unit.md']);
  r.plant('plain', ['client-token', 'brief.md']);
  const { manager, persistence } = fixture([
    { name: 'asst', class: 'assistant', workspaceId: 'ws-1', proxy: false },
    { name: 'plain', type: 'claude', workspaceId: 'ws-1', proxy: false },
  ], r.deps);
  persistence.listForWorkspace = (ws) => persistence.list().filter((e) => e.workspaceId === ws);
  assert.deepStrictEqual(await manager.purgeWorkspace('ws-1'), { killed: [], dropped: ['asst', 'plain'], kept: [] });
  assert.strictEqual(r.fs.existsSync(r.seat('asst')), false);
  assert.deepStrictEqual(r.fs.readdirSync(r.seat('plain')), ['brief.md']);
});

test('_bindHold: purgeWorkspace drops a dropped record\'s keep-warm hold binding', async () => {
  const { WireTelemetry } = require('../wire-telemetry');
  const r = seatRoot();
  const { manager, persistence } = fixture([{ name: 'plain', type: 'claude', workspaceId: 'ws-1', proxy: false }], r.deps);
  persistence.listForWorkspace = (ws) => persistence.list().filter((e) => e.workspaceId === ws);
  manager._wireTelemetry = new WireTelemetry({});
  manager._wireTelemetry.noteSession('plain', 'sid-p');
  assert.deepStrictEqual(await manager.purgeWorkspace('ws-1'), { killed: [], dropped: ['plain'], kept: [] });
  assert.strictEqual(manager._wireTelemetry.sessionFor('plain'), null);
});

test('_bindHold: session:forget drops the forgotten record\'s keep-warm hold binding', () => {
  const { WireTelemetry } = require('../wire-telemetry');
  const { forget, persistence, manager } = fixture([{ name: 'x', type: 'claude', keepWarmAlways: true, archivedAt: 1, proxy: false }]);
  manager._wireTelemetry = new WireTelemetry({});
  manager._wireTelemetry.noteSession('x', 'old-sid');
  assert.strictEqual(forget('x'), true);
  assert.strictEqual(persistence.get('x'), null, 'ENTER: the record was dropped');
  assert.strictEqual(manager._wireTelemetry.sessionFor('x'), null);
});

test('session:forget of a running seat is refused: no record drop, no seat files removed', () => {
  const r = seatRoot();
  r.plant('asst', ['client-token', 'brief.md', 'memory/unit.md']);
  const { forget, persistence, manager, order } = fixture([{ name: 'asst', class: 'assistant', proxy: false }], r.deps);
  manager.sessions.set('asst', { name: 'asst' });
  let filesForgotten = 0;
  const realForget = manager.forgetSeatFiles.bind(manager);
  manager.forgetSeatFiles = (...a) => { filesForgotten += 1; return realForget(...a); };
  assert.deepStrictEqual(forget('asst'), { ok: false, error: 'running' });
  assert.deepStrictEqual(order, []);
  assert.strictEqual(filesForgotten, 0);
  assert.ok(persistence.get('asst'));
  assert.ok(r.fs.existsSync(r.path.join(r.seat('asst'), 'memory', 'unit.md')));
  manager.sessions.delete('asst');
  assert.strictEqual(forget('asst'), true);
  assert.strictEqual(filesForgotten, 1);
  assert.strictEqual(persistence.get('asst'), null);
});

test('session:forget drops the seat\'s reminders so a later seat of the name cannot receive them', () => {
  const removed = [];
  const { forget } = fixture([{ name: 'seat', proxy: null }], {
    getRemindScheduler: () => ({ removeForAgent: (n) => { removed.push(n); return 1; } }),
  });
  assert.strictEqual(forget('seat'), true);
  assert.deepStrictEqual(removed, ['seat']);
});

test('session:forget reconciles the codex hooks swap of a forgotten codex seat, and only a codex one', () => {
  const calls = [];
  const codex = { name: 'cx', type: 'codex', cwd: '/repo' };
  const f = fixture([codex, { name: 'cl', type: 'claude', cwd: '/repo' }], {},
    { reconcileCodexSwaps: (records) => calls.push(records) });
  f.forget('cx');
  f.forget('cl');
  assert.deepStrictEqual(calls, [[codex]]);
});

function treeFixture(isDirty) {
  const { mkTmpRoot } = require('./lib/tmp-roots');
  const fs = require('node:fs');
  const path = require('node:path');
  const tree = mkTmpRoot('clx-forget-wt-');
  const PENDING_DIR = mkTmpRoot('clx-forget-pend-');
  fs.mkdirSync(path.join(PENDING_DIR, 'wt'));
  fs.writeFileSync(path.join(PENDING_DIR, 'wt', 'm.json'), '{}');
  const removed = [];
  const f = fixture([{ name: 'wt', type: 'claude', archivedAt: 1, proxy: false, worktree: { path: tree, branch: 't1' } }], {
    PENDING_DIR, fs,
    gitWorktree: { isDirty: async () => isDirty, removeWorktree: async (p) => { removed.push(p); return { ok: true }; } },
  }, { fs });
  return { ...f, tree, removed, pendingDir: path.join(PENDING_DIR, 'wt'), fs };
}

test('forgetTree: session:forget of an archived worktree record with uncommitted work is refused: tree, record and pending mail stay', async () => {
  const f = treeFixture({ ok: true, dirty: true });
  assert.deepStrictEqual(await f.forget('wt'), { ok: false, error: `uncommitted work in ${f.tree}` });
  assert.deepStrictEqual(f.removed, []);
  assert.ok(f.persistence.get('wt'));
  assert.ok(f.fs.existsSync(f.pendingDir));
});

test('forgetTree: a dirty tree refuses the forget before destroy runs, so the seat\'s keep-warm hold is not disarmed', async () => {
  const f = treeFixture({ ok: true, dirty: true });
  let destroys = 0;
  f.manager.destroy = async () => { destroys += 1; return { ok: true, worktreeRemoved: true }; };
  assert.strictEqual((await f.forget('wt')).ok, false);
  assert.strictEqual(destroys, 0);
});

test('forgetTree: session:forget of an archived worktree record it cannot inspect is refused with the inspect error', async () => {
  const f = treeFixture({ ok: false, error: 'not a git repository' });
  assert.deepStrictEqual(await f.forget('wt'), { ok: false, error: `${f.tree}: not a git repository` });
  assert.deepStrictEqual(f.removed, []);
  assert.ok(f.persistence.get('wt'));
});

test('forgetTree: session:forget of an archived clean worktree record removes the tree, the record and the pending mail', async () => {
  const f = treeFixture({ ok: true, dirty: false });
  assert.ok(f.fs.existsSync(f.pendingDir), 'ENTER: mail is parked for wt');
  assert.strictEqual(await f.forget('wt'), true);
  assert.deepStrictEqual(f.removed, [f.tree]);
  assert.strictEqual(f.persistence.get('wt'), null);
  assert.strictEqual(f.fs.existsSync(f.pendingDir), false);
});

test('forgetRecord: session:forget of a plain record drops its pending mail', () => {
  const { mkTmpRoot } = require('./lib/tmp-roots');
  const fs = require('node:fs');
  const path = require('node:path');
  const PENDING_DIR = mkTmpRoot('clx-forget-pend-');
  fs.mkdirSync(path.join(PENDING_DIR, 'p'));
  const { forget } = fixture([{ name: 'p', type: 'claude', proxy: false }], { PENDING_DIR, fs });
  assert.strictEqual(forget('p'), true);
  assert.strictEqual(fs.existsSync(path.join(PENDING_DIR, 'p')), false);
});
