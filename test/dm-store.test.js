'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { createSessionManager } = require('../session-manager');
const { pathFor, runDirFor } = require('../clodex-paths');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const CWD = os.tmpdir();

function boot(opts = {}) {
  const root = mkTmpRoot('clx-dm-run-');
  const home = mkTmpRoot('clx-dm-home-');
  const writes = new Map();
  let pending = null;
  const store = new Map();
  const persistence = {
    list: () => [...store.values()],
    get: (n) => store.get(n) || null,
    upsert: (e) => store.set(e.name, { ...(store.get(e.name) || {}), ...e }),
    remove: (n) => store.delete(n),
    setSessionId: () => {}, setStripLevel: () => {}, setLabel: () => {},
    setArchived: () => {}, setRosterSent: () => {},
  };
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: home,
    fs, path, pathFor, runDirFor,
    PENDING_DIR: path.join(root, 'pending'),
    MSG_DIR: path.join(root, 'messages'),
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    getPersistence: () => persistence,
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getEnvScopes: () => ({ all: () => ({ global: {}, workspaces: {} }) }),
    getUserDataPath: () => root,
    resolveProxyBase: () => null,
    resolveProxyAgentId: () => null,
    normalizeProxyBase: (v) => v,
    randBase36: (n) => 'x'.repeat(n),
    lastTranscriptWrite: () => null,
    memoryStore: { list: () => [] },
    composeDigest: () => null,
    registry: { register: () => {}, unregister: () => {}, getPeer: async () => null },
    Transport: class { start() {} stop() {} },
    JsonlWatcher: class { start() {} stop() {} },
    pty: {
      spawn: () => {
        const who = pending;
        return {
          onData() {}, onExit() {}, pid: 999, kill() {},
          write(b) { writes.set(who, (writes.get(who) || '') + b); },
        };
      },
    },
    os: tmpHomeOs(),
    notifyOS: () => {},
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    resolveTeam: () => null,
    findProjectRoot: () => null,
    setupClaudeHook: () => path.join(root, 'settings.json'),
    setupCodexHook: (name) => fs.mkdirSync(runDirFor(root, name), { recursive: true }),
    cleanupClaudeHook: () => {}, cleanupCodexHook: () => {}, cleanupSkills: () => {}, cleanupAgentPlugin: () => {},
    writeClaudeDigestFile: () => false,
    buildIpcPrompt: () => '', bakePrompt: () => '',
    teeBlindBackend: () => null,
    readEffectiveClaudeEnv: () => ({}),
    mergeSessionEnv: () => ({ ...process.env }),
    strictMcpReason: () => null,
    scrubInheritedClaudeMarkers: (e) => e,
    resolveSystemPromptFile: () => null,
    mergeClaudeSystemPrompt: (a) => ({ cleaned: [...a], append: null }),
    readAppendBodies: () => [], pluginGrammarLines: () => [],
    getAgentLibrary: () => ({ list: () => [] }),
    getPromptLibrary: () => ({ raw: () => null }),
    writeAgentPlugin: () => null, effectiveInjectedAgents: () => [], effectiveInjectedSkills: () => [],
    unresolvedSubagentRefs: () => [], deliverSkills: () => null, skillDeliveryProviders: () => ['claude', 'codex'],
    unionEnabled: require('../scope-util').unionEnabled,
    intentEnabled: require('../intent-catalog').intentEnabled,
    intentEnabledFor: require('../intent-registry').intentEnabledFor,
    intentEnabledForSeat: require('../intent-registry').intentEnabledForSeat,
    withoutPrivilegedIntentsFor: require('../intent-registry').withoutPrivilegedIntentsFor,
    bodyModeFor: require('../intent-registry').bodyModeFor,
    validIntentNames: require('../intent-registry').validIntentNames,
    parkDelivery: require('../pending-store').parkDelivery,
    parkIdInUse: require('../pending-store').parkIdInUse,
    claimParkedById: require('../pending-store').claimParkedById,
    claimParkedByKey: require('../pending-store').claimParkedByKey,
    drainPending: () => [], countPending: () => 0, peekPending: () => [],
    hasActivePending: () => false,
    isDraftOpen: require('../proxy-util').isDraftOpen,
    shouldHoldDm: require('../proxy-util').shouldHoldDm,
    peerStatusLabel: require('../proxy-util').peerStatusLabel,
    InjectQueue: require('../inject-queue').InjectQueue,
    whichBin: () => null,
    codexStatusLineArg: () => [],
    mergeCodexInstructions: (a) => ({ cleaned: [...a], merged: '' }),
    spillToFile: () => null,
    isAlive: () => false,
    scheduleTrayRefresh: () => {}, refreshAppMenu: () => {}, refreshTrayMenu: () => {},
    INJECT_BOOT_MAXWAIT: 0, INJECT_QUIET_MAXWAIT: 0, INJECT_QUIET_MS: 0,
    SHORT_TEXT_DELAY: 0, LONG_TEXT_DELAY: 0, LONG_TEXT_THRESHOLD: 1e9,
    INJECT_HOLD_TIMEOUT: 60_000,
    turnStartWindowMs: 0,
    ...opts.deps,
  });
  const m = new SessionManager();
  m._sendToSession = () => {};
  const casts = [];
  m._broadcast = (ch, payload) => { casts.push({ ch, payload }); };
  const spawned = [];
  const spawn = async (name) => {
    pending = name;
    await m.create(name, 'claude', CWD, [], null, 'ws');
    const s = m.sessions.get(name);
    assert.ok(s, `ENTER: create() must have put ${name} in the map`);
    spawned.push(s);
    return s;
  };
  const stop = () => {
    for (const s of spawned) {
      try { if (s.sentinel) s.sentinel.stop(); } catch {}
      try { if (s.watcher) s.watcher.stop(); } catch {}
      try { if (s.ctxWatcher) s.ctxWatcher.close(); } catch {}
      clearTimeout(s._bootDrainTimer);
      clearTimeout(s._injectHoldTimer);
      clearTimeout(s._bootSettleTimer);
      clearTimeout(s._parkCapTimer);
      clearTimeout(s._replayFallbackTimer);
      clearTimeout(s._specConfirmTimer);
      clearTimeout(s._dmConfirmTimer);
    }
  };
  return {
    m, spawn, stop, casts, home, persistence,
    pendingDir: path.join(root, 'pending'),
    seen: (name) => writes.get(name) || '',
    parked: (name, re) => {
      const dir = path.join(root, 'pending', name);
      let files;
      try { files = fs.readdirSync(dir); } catch { return 0; }
      return files.filter((f) => f.endsWith('.json') && !f.startsWith('.')).filter((f) => {
        try {
          const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          return obj && typeof obj.text === 'string' && re.test(obj.text);
        } catch { return false; }
      }).length;
    },
    parkedPayloads: (name, re) => {
      const dir = path.join(root, 'pending', name);
      let files;
      try { files = fs.readdirSync(dir); } catch { return []; }
      const out = [];
      for (const f of files.filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort()) {
        try {
          const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          if (!obj || typeof obj.text !== 'string' || !re.test(obj.text)) continue;
          out.push(obj);
        } catch {}
      }
      return out;
    },
    parkedIds: (name, re) => {
      const dir = path.join(root, 'pending', name);
      let files;
      try { files = fs.readdirSync(dir); } catch { return []; }
      const out = [];
      for (const f of files.filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort()) {
        try {
          const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          if (!obj || typeof obj.text !== 'string' || !re.test(obj.text)) continue;
          const parts = f.split('.');
          const id = obj.id || (parts.length === 4 ? parts[2] : null);
          if (id) out.push(id);
        } catch {}
      }
      return out;
    },
  };
}

const { createDmStore, DM_BODY_CAP } = require('../dm-store');
const { maskSecrets } = require('../log-mask');
const pendingStore = require('../pending-store');

const quietLog = { info() {}, warn() {}, error() {}, debug() {} };
const dm = (target, body, urgent = false) => ({ type: 'dm', target, body, urgent });

function mkStore(opts = {}) {
  const dir = mkTmpRoot('clx-dmstore-');
  const dbPath = path.join(dir, 'dm-store.sqlite');
  const store = createDmStore({ dbPath, fs, maskSecrets, log: quietLog, ...opts });
  return { store, dbPath, dir };
}

function rows(dbPath, where = '1=1', ...args) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath);
  try { return db.prepare(`SELECT * FROM dm WHERE ${where} ORDER BY ts, rowid`).all(...args); } finally { db.close(); }
}

function ftsHits(dbPath, query) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath);
  try { return db.prepare('SELECT rowid FROM dm_fts WHERE dm_fts MATCH ?').all(query).length; } finally { db.close(); }
}

function tracked(store) {
  const outcomes = [];
  return {
    outcomes,
    store: {
      record: (m) => store.record(m),
      outcome: (id, v) => { outcomes.push(v); return store.outcome(id, v); },
      stats: () => store.stats(),
    },
  };
}

async function until(fn, tries = 400) {
  for (let i = 0; i < tries; i++) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 5));
  }
  return fn();
}

function withStore(opts = {}) {
  const s = mkStore(opts.store || {});
  const t = tracked(s.store);
  const app = boot({ deps: { getDmStore: () => t.store, outboxKnowsOrigin: () => false, markOutboxOrigin: () => {}, AGENT_NAME_RE: /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/, getPeerManager: () => ({ statuses: () => [], get: () => null }), ...(opts.deps || {}) } });
  app.m._teamOf = (seat) => (seat && seat.name === 'sender' ? { name: 'alpha' } : seat && seat.name === 'target' ? { name: 'beta' } : null);
  return { ...s, app, outcomes: t.outcomes };
}

test('the store file is created 0600 with the dm table and its fts index', () => {
  const { store, dbPath } = mkStore();
  try {
    assert.strictEqual(store.available, true);
    assert.strictEqual(fs.statSync(dbPath).mode & 0o777, 0o600);
    assert.deepStrictEqual(store.stats(), { rows: 0, oldestTs: null, failures: 0, lastFailureTs: null, gapSince: null });
  } finally { store.close(); }
});

test('a local dm is one row with both gens, the sender team and outcome delivered', async () => {
  const h = withStore();
  try {
    const sender = await h.app.spawn('sender');
    const target = await h.app.spawn('target');
    h.app.m._handleIntent('sender', dm('target', 'hello t2890 there'));
    assert.ok(await until(() => /hello t2890 there/.test(h.app.seen('target'))), 'ENTER: the dm reached the target');
    assert.ok(await until(() => h.outcomes.includes('delivered')));
    const all = rows(h.dbPath);
    assert.strictEqual(all.length, 1);
    const r = all[0];
    assert.deepStrictEqual(
      { kind: r.kind, from_name: r.from_name, from_gen: r.from_gen, from_peer: r.from_peer, to_name: r.to_name, to_gen: r.to_gen, to_peer: r.to_peer, team: r.team, ticket_hint: r.ticket_hint, urgent: r.urgent, body: r.body, outcome: r.outcome },
      { kind: 'dm', from_name: 'sender', from_gen: sender.createdAt, from_peer: null, to_name: 'target', to_gen: target.createdAt, to_peer: null, team: 'alpha', ticket_hint: 't2890', urgent: 0, body: 'hello t2890 there', outcome: 'delivered' });
    assert.ok(Number.isFinite(r.from_gen) && Number.isFinite(r.to_gen));
  } finally { h.app.stop(); h.store.close(); }
});

test('a body over the spill threshold is stored whole', async () => {
  const h = withStore();
  try {
    await h.app.spawn('sender');
    await h.app.spawn('target');
    const body = 'word '.repeat(1200);
    assert.ok(Buffer.byteLength(body) > 3072, 'ENTER: the body is over MSG_SPILL_THRESHOLD');
    h.app.m._handleIntent('sender', dm('target', body));
    const all = rows(h.dbPath);
    assert.strictEqual(all.length, 1);
    assert.strictEqual(all[0].body, body);
    assert.strictEqual(all[0].bytes, Buffer.byteLength(body));
  } finally { h.app.stop(); h.store.close(); }
});

function holdIdle(target) {
  target.activityState = 'idle';
  target.activityTs = Date.now() - 24 * 60 * 60 * 1000;
}

test('a dm parked then drained stays one row and ends delivered', async () => {
  const h = withStore({ deps: { drainPending: pendingStore.drainPending } });
  try {
    await h.app.spawn('sender');
    const target = await h.app.spawn('target');
    holdIdle(target);
    h.app.m._handleIntent('sender', dm('target', 'PARK ME'));
    assert.strictEqual(h.app.parked('target', /PARK ME/), 1, 'ENTER: the dm was parked');
    assert.deepStrictEqual(h.outcomes, ['parked', 'parked']);
    const texts = h.app.m._drainParkedBatch(target, 'test.1', 'idle');
    assert.strictEqual(texts.length, 1, 'ENTER: the drain claimed the park');
    const all = rows(h.dbPath);
    assert.strictEqual(all.length, 1);
    assert.strictEqual(all[0].outcome, 'delivered');
    clearTimeout(target._parkCapTimer);
  } finally { h.app.stop(); h.store.close(); }
});

test('a resent park stays one row and ends delivered', async () => {
  const h = withStore();
  try {
    await h.app.spawn('sender');
    const target = await h.app.spawn('target');
    holdIdle(target);
    h.app.m._handleIntent('sender', dm('target', 'RESEND ME'));
    const [parkId] = h.app.parkedIds('target', /RESEND ME/);
    assert.ok(parkId, 'ENTER: the dm was parked under an id');
    h.app.m._handleIntent('sender', { type: 'resend', id: parkId });
    const all = rows(h.dbPath);
    assert.strictEqual(all.length, 1);
    assert.strictEqual(all[0].outcome, 'delivered');
    clearTimeout(target._parkCapTimer);
  } finally { h.app.stop(); h.store.close(); }
});

test('a peer dm held while the peer is offline, then sent on reconnect, is one row: held then sent', async () => {
  const peer = { id: 'p1', label: 'laptop', online: false, caps: ['dm'] };
  const sentToPeer = [];
  const conn = { dm: (payload, cb) => { sentToPeer.push(payload); cb({ ok: true, delivered: true }); } };
  const h = withStore({ deps: { getPeerManager: () => ({ statuses: () => [peer], get: () => conn }) } });
  try {
    await h.app.spawn('sender');
    await h.app.m._handleIntent('sender', dm('bob@laptop', 'over the wire'));
    assert.deepStrictEqual(h.outcomes, ['held']);
    peer.online = true;
    h.app.m._flushPeerHeld('p1');
    assert.strictEqual(sentToPeer.length, 1, 'ENTER: the held dm went out on reconnect');
    assert.deepStrictEqual(h.outcomes, ['held', 'sent']);
    const all = rows(h.dbPath);
    assert.strictEqual(all.length, 1);
    assert.deepStrictEqual([all[0].to_name, all[0].to_peer, all[0].to_gen, all[0].team, all[0].outcome], ['bob', 'laptop', null, 'alpha', 'sent']);
    clearInterval(h.app.m._peerHeldSweep);
  } finally { h.app.stop(); h.store.close(); }
});

test('a dm claimed from a peer outbox is one row with from_peer', async () => {
  const h = withStore({ deps: { getPeerManager: () => ({ statuses: () => [{ id: 'p1', label: 'hub' }] }) } });
  try {
    const target = await h.app.spawn('target');
    h.app.m._deliverClaimedDms('p1', [{ from: 'bob', to: 'target', body: 'from afar', urgent: false, ref: 'r1' }]);
    assert.ok(await until(() => /from afar/.test(h.app.seen('target'))), 'ENTER: the claimed dm reached the target');
    const all = rows(h.dbPath);
    assert.strictEqual(all.length, 1);
    assert.deepStrictEqual([all[0].from_name, all[0].from_peer, all[0].from_gen, all[0].to_gen, all[0].team], ['bob', 'hub', null, target.createdAt, 'beta']);
  } finally { h.app.stop(); h.store.close(); }
});

test('a dm posted by a peer to /api/dm is one row with from_peer', async () => {
  const h = withStore();
  try {
    await h.app.spawn('target');
    const deliverDm = remoteDeliverDm(h.app.m);
    const resp = deliverDm({ to: 'target', from: 'carol', origin: 'desk', body: 'posted in', urgent: false });
    assert.strictEqual(resp.ok, true, 'ENTER: the inbound dm was accepted');
    const all = rows(h.dbPath);
    assert.strictEqual(all.length, 1);
    assert.deepStrictEqual([all[0].kind, all[0].from_name, all[0].from_peer, all[0].to_name], ['dm', 'carol', 'desk', 'target']);
  } finally { h.app.stop(); h.store.close(); }
});

test('the operator panel message is kind operator', async () => {
  const h = withStore();
  try {
    await h.app.spawn('target');
    const r = h.app.m.deliverAsOperator('target', 'from the panel');
    assert.strictEqual(r.ok, true, 'ENTER: the panel message was accepted');
    const all = rows(h.dbPath);
    assert.strictEqual(all.length, 1);
    assert.deepStrictEqual([all[0].kind, all[0].from_name, all[0].to_name, all[0].team], ['operator', 'user', 'target', 'beta']);
  } finally { h.app.stop(); h.store.close(); }
});

for (const [kind, sender, via] of [
  ['reminder', 'reminder', 'gated'],
  ['roster notice', 'team', 'deliver'],
  ['team notice', 'clodex', 'deliver'],
  ['ticket-loop notice', 'ticket-loop', 'gated'],
  ['exec result', 'exec', 'gated'],
  ['terminal result', 'terminal', 'gated'],
  ['memory notice', 'memory', 'deliver'],
  ['inbox reply', 'user', 'deliver'],
  ['sub traffic', 'sender', 'sub'],
]) {
  test(`a ${kind} (sender ${sender}) writes no row`, async () => {
    const h = withStore();
    try {
      await h.app.spawn('sender');
      await h.app.spawn('target');
      if (via === 'gated') h.app.m._gatedDeliver('target', sender, `NOTICE ${kind}`, false);
      else if (via === 'deliver') h.app.m._deliverMessage('target', sender, `NOTICE ${kind}`, 'dm');
      else h.app.m._handleIntent(sender, { type: 'sub', target: 'helper', body: `NOTICE ${kind}` });
      if (via !== 'sub') assert.ok(await until(() => h.app.seen('target').includes(`NOTICE ${kind}`)), `ENTER: the ${kind} was delivered`);
      assert.strictEqual(rows(h.dbPath).length, 0);
    } finally { h.app.stop(); h.store.close(); }
  });
}

test('a token-shaped secret is stored masked: fts finds the neighbour word, not the secret', () => {
  const { store, dbPath } = mkStore();
  try {
    const id = store.record({ kind: 'dm', fromName: 'a', toName: 'b', body: 'deploy with token=ghpzq7SECRET9k banana' });
    assert.ok(id, 'ENTER: the row was written');
    const [r] = rows(dbPath);
    assert.strictEqual(r.body.includes('ghpzq7SECRET9k'), false);
    assert.strictEqual(ftsHits(dbPath, '"ghpzq7SECRET9k"'), 0);
    assert.strictEqual(ftsHits(dbPath, 'banana'), 1);
  } finally { store.close(); }
});

test('a body over 64 KB is capped and bytes keeps the original length', () => {
  const { store, dbPath } = mkStore();
  try {
    store.record({ kind: 'dm', body: 'x'.repeat(DM_BODY_CAP + 10) });
    const [r] = rows(dbPath);
    assert.deepStrictEqual([r.body.length, r.bytes], [DM_BODY_CAP, DM_BODY_CAP + 10]);
  } finally { store.close(); }
});

test('sweep removes an expired row and its fts entry, keeping a fresh one', () => {
  const day = 24 * 60 * 60 * 1000;
  const t0 = 1_000_000_000_000;
  const { store, dbPath } = mkStore({ getRetainDays: () => 90 });
  try {
    store.record({ kind: 'dm', body: 'ancient papaya', ts: t0 - 91 * day });
    store.record({ kind: 'dm', body: 'recent mango', ts: t0 - day });
    assert.strictEqual(ftsHits(dbPath, 'papaya'), 1, 'ENTER: the old row is indexed');
    assert.strictEqual(store.sweep(t0), 1);
    assert.deepStrictEqual(rows(dbPath).map((r) => r.body), ['recent mango']);
    assert.strictEqual(ftsHits(dbPath, 'papaya'), 0);
    assert.strictEqual(ftsHits(dbPath, 'mango'), 1);
  } finally { store.close(); }
});

test('retainDays 0 captures nothing and sweeps everything', () => {
  let days = 90;
  const { store, dbPath } = mkStore({ getRetainDays: () => days });
  try {
    assert.ok(store.record({ kind: 'dm', body: 'kept' }), 'ENTER: capture is on at 90');
    days = 0;
    assert.strictEqual(store.record({ kind: 'dm', body: 'dropped' }), null);
    store.sweep();
    assert.strictEqual(rows(dbPath).length, 0);
  } finally { store.close(); }
});

test('scheduleSweeps sweeps at start and arms a daily interval', () => {
  const armed = [];
  const { store } = mkStore({ getRetainDays: () => 0, setIntervalFn: (fn, ms) => { armed.push(ms); return { unref() {} }; }, clearIntervalFn: () => {} });
  try {
    store.scheduleSweeps();
    assert.deepStrictEqual(armed, [24 * 60 * 60 * 1000]);
  } finally { store.close(); }
});

test('a locked database fails the capture at once, counts it, and the dm is still delivered', async () => {
  const h = withStore();
  const { DatabaseSync } = require('node:sqlite');
  const locker = new DatabaseSync(h.dbPath);
  try {
    await h.app.spawn('sender');
    await h.app.spawn('target');
    locker.exec('BEGIN EXCLUSIVE');
    const t = Date.now();
    h.app.m._handleIntent('sender', dm('target', 'locked out'));
    assert.ok(Date.now() - t < 1000, 'the capture did not wait on the lock');
    assert.ok(await until(() => /locked out/.test(h.app.seen('target'))), 'the dm was delivered');
    const st = h.store.stats();
    assert.ok(st.failures >= 1);
    assert.ok(Number.isFinite(st.gapSince));
  } finally { try { locker.exec('ROLLBACK'); } catch {} locker.close(); h.app.stop(); h.store.close(); }
});

test('a record that throws does not fail the delivery and shows in stats().failures', async () => {
  const h = withStore({ store: { maskSecrets: () => { throw new Error('boom'); } } });
  try {
    await h.app.spawn('sender');
    await h.app.spawn('target');
    h.app.m._handleIntent('sender', dm('target', 'still arrives'));
    assert.ok(await until(() => /still arrives/.test(h.app.seen('target'))));
    assert.strictEqual(rows(h.dbPath).length, 0);
    assert.strictEqual(h.store.stats().failures, 1);
  } finally { h.app.stop(); h.store.close(); }
});

test('an unopenable store runs without capture and logs the open failure once', () => {
  const warned = [];
  const { store } = mkStore({ log: { warn: (tag, msg) => warned.push(msg) }, openDatabase: () => { throw new Error('no sqlite'); } });
  assert.strictEqual(store.available, false);
  assert.strictEqual(store.record({ kind: 'dm', body: 'a' }), null);
  assert.strictEqual(store.record({ kind: 'dm', body: 'b' }), null);
  assert.deepStrictEqual(warned, ['open failed: no sqlite', 'record failed: store unavailable']);
  assert.strictEqual(store.stats().failures, 3);
  store.close();
});

test('a second seat created with a deleted seat\'s name gets a different gen', async () => {
  const h = withStore();
  try {
    await h.app.spawn('sender');
    const first = await h.app.spawn('target');
    h.app.m._handleIntent('sender', dm('target', 'to the first'));
    h.app.m.sessions.delete('target');
    h.app.persistence.remove('target');
    const t = Date.now();
    while (Date.now() === t) {}
    const second = await h.app.spawn('target');
    assert.notStrictEqual(second, first, 'ENTER: a new seat holds the name');
    h.app.m._handleIntent('sender', dm('target', 'to the second'));
    assert.deepStrictEqual(rows(h.dbPath).map((r) => r.to_gen), [first.createdAt, second.createdAt]);
    assert.notStrictEqual(first.createdAt, second.createdAt);
  } finally { h.app.stop(); h.store.close(); }
});

function remoteDeliverDm(manager) {
  const { createRemoteWiring } = require('../remote-wiring');
  let srv = null;
  const deps = {
    path, fs, os: tmpHomeOs(),
    log: quietLog,
    DEFAULT_WORKSPACE_ID: 'default',
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    REGISTRY_DIR: '/tmp/reg', OUTBOX_DIR: '/tmp/outbox', SELF_LABEL: 'box',
    parseCtxFile: () => null, countTurns: () => ({ ok: true, turns: 0, lastTurnTs: null, skipped: 0 }), jsonlToMessages: () => [], sliceSince: () => ({ messages: [] }),
    ensureDir: () => {}, homeRelativize: (x) => x,
    claimOutbox: () => [], listOutboxOrigins: () => [],
    manager, proxyPoller: { snapshot: () => null },
    loadManifest: () => { throw new Error('no teams here'); },
    restartClodex: () => {}, restartSession: () => {}, peerProxyView: () => null,
    readSessionArgs: () => ({ ok: false }), applySessionArgs: () => ({ ok: true }),
    readSkillCatalog: () => ({ ok: false }), applySessionSkills: () => ({ ok: false }),
    fetchProxyContext: () => {}, fetchProxyReport: () => {}, fetchProxyBust: () => {},
    fetchSessionFiles: () => {}, fetchFilePeek: () => {}, fetchFileDiff: () => {},
    CLAUDE_TOOLS: ['Bash', 'Read'],
    getPromptLibrary: () => ({ list: () => [] }),
    getAgentLibrary: () => ({ list: () => [] }),
    getSkillLibrary: () => ({ list: () => [] }),
    getPersistence: () => ({ list: () => [], get: () => null }),
    getUiSettings: () => ({ get: () => ({ remoteEnabled: true, remotePort: 0 }) }),
    getWorkspaces: () => ({ get: () => ({}) }),
    getNotifications: () => null,
    getRemoteServer: () => srv, setRemoteServer: (v) => { srv = v; },
    setRemoteError: () => {}, getDrawerPtys: () => null,
    readRemoteEnvToken: () => null, resolveRemoteToken: (a, b) => a || b || null,
    appVersion: '9.9.9', isPackaged: () => false,
    getWebInfo: () => null, getWirescopeInfo: () => null,
  };
  const remoteMod = require('../remote');
  const orig = remoteMod.RemoteServer;
  let opts = null;
  remoteMod.RemoteServer = function (o) {
    opts = o;
    return { start: () => Promise.resolve(), stop() {}, port: 0, notifySessions() {}, setWtermCallbacks() {} };
  };
  try { createRemoteWiring(deps).syncRemoteServer(); } finally { remoteMod.RemoteServer = orig; }
  return opts.deliverDm;
}
