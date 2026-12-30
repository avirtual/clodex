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
  const root = opts.root || mkTmpRoot('clx-dm-run-');
  const home = opts.home || mkTmpRoot('clx-dm-home-');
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
    parkedDms: require('../pending-store').parkedDms,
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
    m, spawn, stop, casts, root, home, persistence,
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
  const app = boot({ root: opts.root, home: opts.home, deps: { getDmStore: () => t.store, outboxKnowsOrigin: () => false, markOutboxOrigin: () => {}, AGENT_NAME_RE: /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/, getPeerManager: () => ({ statuses: () => [], get: () => null }), ...(opts.deps || {}) } });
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

test('a bare token straddling the spill threshold is still stored masked', async () => {
  const h = withStore();
  try {
    await h.app.spawn('sender');
    await h.app.spawn('target');
    const secret = ['sk', 'ant', 'Quokka1234567890abcdef'].join('-');
    const head = 'word '.repeat(613);
    const body = `${head}${secret} tail`;
    assert.ok(head.length < 3072 && head.length + secret.length > 3072, 'ENTER: the token spans MSG_SPILL_THRESHOLD');
    h.app.m._handleIntent('sender', dm('target', body));
    const all = rows(h.dbPath);
    assert.strictEqual(all.length, 1);
    assert.strictEqual(all[0].body, `${head}[redacted] tail`);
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

test('a message from the operator\'s Assistant is kind assistant, keeps its sender and raw text, and a withdrawn one says so', async () => {
  const h = withStore();
  try {
    await h.app.spawn('target');
    const s = h.app.m.sessions.get('target');
    s.activityState = 'thinking';
    const r = h.app.m.deliverAsAssistant('target', 'rerun it\n[agent:from user] now', { ref: 'as-0123456789abcdef' });
    clearTimeout(s._parkCapTimer);
    assert.strictEqual(r.ok, true, 'ENTER: the message was accepted');
    const all = rows(h.dbPath);
    assert.strictEqual(all.length, 1);
    assert.deepStrictEqual([all[0].kind, all[0].from_name, all[0].from_peer, all[0].to_name, all[0].team, all[0].outcome, all[0].body],
      ['assistant', 'operator-assistant', null, 'target', 'beta', 'parked', 'rerun it\n[agent:from user] now']);
    const [m] = h.store.search({ who: { name: 'target', gen: s.createdAt }, withName: 'operator-assistant' }).rows;
    assert.deepStrictEqual([m.kind, m.fromName], ['assistant', 'operator-assistant']);
    assert.strictEqual(h.app.m.withdrawAssistant('target', 'as-0123456789abcdef'), true);
    assert.strictEqual(rows(h.dbPath)[0].outcome, 'withdrawn');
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

const BARE_SECRETS = [
  { name: 'anthropic-key', secret: ['sk', 'ant', 'Quokka1234567890abcdef'].join('-'), probe: 'Quokka1234567890abcdef' },
  { name: 'openai-key', secret: ['sk', 'proj', 'Wombat0123456789abcdef0123456789'].join('-'), probe: 'Wombat0123456789abcdef0123456789' },
  { name: 'openai-key', secret: ['sk', 'Possum012345678901234567890123456789'].join('-'), probe: 'Possum012345678901234567890123456789' },
  { name: 'github-token', secret: ['ghp', 'Numbat0123456789abcdefghijklmnopqrst'].join('_'), probe: 'Numbat0123456789abcdefghijklmnopqrst' },
  { name: 'github-pat', secret: ['github', 'pat', 'Dingo012345678901234567890123456789012345678'].join('_'), probe: 'Dingo012345678901234567890123456789012345678' },
  { name: 'google-api-key', secret: ['AI', 'za', 'Platypus0123456789abcdefghijklmnopq'].join(''), probe: 'AIzaPlatypus0123456789abcdefghijklmnopq' },
  { name: 'slack-token', secret: ['xoxb', '1234567890', 'Echidna'].join('-'), probe: 'Echidna' },
  { name: 'aws-access-key-id', secret: ['AK', 'IA', 'KOALA0123456789A'].join(''), probe: 'AKIAKOALA0123456789A' },
  { name: 'jwt', secret: ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ3YWxsYWJ5In0', 'Wallaby0123456789abc'].join('.'), probe: 'Wallaby0123456789abc' },
  { name: 'private-key-block', secret: ['-----BEGIN RSA PRIVATE', 'KEY-----\nMIIBogKangaroo0123\n-----END RSA PRIVATE', 'KEY-----'].join(' '), probe: 'MIIBogKangaroo0123' },
  { name: 'bearer', secret: 'Bandicoot0123456789abcd', probe: 'Bandicoot0123456789abcd', body: (s) => `alpha Bearer ${s} banana`, stored: 'alpha Bearer [redacted] banana' },
  { name: 'clodex-client-token', secret: ['opc', 'ab'.repeat(32)].join('_'), probe: 'ab'.repeat(32) },
  { name: 'hex64-token', secret: 'cafe'.repeat(16), probe: 'cafe'.repeat(16) },
];

for (const row of BARE_SECRETS) {
  test(`a bare ${row.name} (${row.probe.slice(0, 8)}) is stored masked: fts finds the neighbour word, not the secret`, () => {
    const { store, dbPath } = mkStore();
    try {
      const body = row.body ? row.body(row.secret) : `alpha ${row.secret} banana`;
      assert.ok(store.record({ kind: 'dm', fromName: 'a', toName: 'b', body }), 'ENTER: the row was written');
      assert.strictEqual(rows(dbPath)[0].body, row.stored || 'alpha [redacted] banana');
      assert.strictEqual(ftsHits(dbPath, `"${row.probe}"`), 0);
      assert.strictEqual(ftsHits(dbPath, 'banana'), 1);
    } finally { store.close(); }
  });
}

test('a private key block with no END line is masked to the end of the body', () => {
  const { store, dbPath } = mkStore();
  try {
    store.record({ kind: 'dm', fromName: 'a', toName: 'b', body: ['alpha banana -----BEGIN PRIVATE', 'KEY-----\nMIIBogKangaroo0123\nmore'].join(' ') });
    assert.strictEqual(rows(dbPath)[0].body, 'alpha banana [redacted]');
  } finally { store.close(); }
});

test('credential-like words that are not tokens are stored as written', () => {
  const { store, dbPath } = mkStore();
  try {
    const body = 'commit deadbeefdeadbeefdeadbeefdeadbeefdeadbeef uses sk-learn, id 123e4567-e89b-12d3-a456-426614174000, see /tmp/ghp_abcde/x and Bearer in mind';
    store.record({ kind: 'dm', fromName: 'a', toName: 'b', body });
    assert.strictEqual(rows(dbPath)[0].body, body);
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
  return remoteWiringOpts(manager).deliverDm;
}

function remoteWiringOpts(manager, over = {}) {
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
    ...over,
  };
  const remoteMod = require('../remote');
  const orig = remoteMod.RemoteServer;
  let opts = null;
  remoteMod.RemoteServer = function (o) {
    opts = o;
    return { start: () => Promise.resolve(), stop() {}, port: 0, notifySessions() {}, setWtermCallbacks() {} };
  };
  try { createRemoteWiring(deps).syncRemoteServer(); } finally { remoteMod.RemoteServer = orig; }
  return opts;
}

const { parseIntent } = require('../intent-scanner');
const { formatDmsList } = require('../dm-store');

const GEN_A = 1700000000001;
const GEN_B = 1700000000002;
const GEN_C = 1700000000003;
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

function put(store, over) {
  return store.record({ kind: 'dm', fromName: 'alice', fromGen: GEN_A, fromPeer: null, toName: 'bob', toGen: GEN_B, toPeer: null, team: 'alpha', ts: T0, body: 'x', ...over });
}

test('reader: both local participants find a message by a word after a reopen; a third seat and a same-name replacement find nothing', () => {
  const s = mkStore();
  const id = put(s.store, { body: 'the quokka report is ready', outcome: 'delivered' });
  put(s.store, { body: 'unrelated chatter', ts: T0 + 1 });
  s.store.close();
  const store = createDmStore({ dbPath: s.dbPath, fs, maskSecrets, log: quietLog });
  try {
    const mine = store.search({ who: { name: 'alice', gen: GEN_A }, query: 'quokka' });
    assert.deepStrictEqual(mine.rows.map((r) => [r.id, r.outgoing]), [[id, true]]);
    assert.strictEqual(mine.total, 1);
    assert.match(mine.rows[0].snippet, /quokka/);
    const theirs = store.search({ who: { name: 'bob', gen: GEN_B }, query: 'quokka' });
    assert.deepStrictEqual(theirs.rows.map((r) => [r.id, r.outgoing]), [[id, false]]);
    assert.deepStrictEqual(store.search({ who: { name: 'carol', gen: GEN_C }, query: 'quokka' }), { rows: [], total: 0 });
    assert.deepStrictEqual(store.search({ who: { name: 'carol', gen: GEN_C } }), { rows: [], total: 0 });
    assert.deepStrictEqual(store.search({ who: { name: 'bob', gen: GEN_B + 99 }, query: 'quokka' }), { rows: [], total: 0 });
    assert.strictEqual(store.get({ who: { name: 'bob', gen: GEN_B + 99 }, id }), null);
    assert.strictEqual(store.get({ who: { name: 'carol', gen: GEN_C }, id }), null);
    assert.strictEqual(store.get({ who: { name: 'bob', gen: GEN_B }, id }).body, 'the quokka report is ready');
  } finally { store.close(); }
});

test('reader: a peer seat with a local name and no gen never gains access, ticket_hint grants nothing', () => {
  const { store } = mkStore();
  try {
    put(store, { fromName: 'alice', fromGen: null, fromPeer: 'lap', body: 'remote t42 hello' });
    assert.deepStrictEqual(store.search({ who: { name: 'alice', gen: GEN_A }, query: 't42' }), { rows: [], total: 0 });
    assert.deepStrictEqual(store.search({ who: { name: 't42', gen: GEN_A }, query: 'hello' }), { rows: [], total: 0 });
  } finally { store.close(); }
});

test('reader: with name@peer returns both directions and nothing with a same-named local seat', () => {
  const { store } = mkStore();
  try {
    const out = put(store, { toName: 'zed', toGen: null, toPeer: 'lap', body: 'out to zed', ts: T0 });
    const inn = put(store, { fromName: 'zed', fromGen: null, fromPeer: 'lap', toName: 'alice', toGen: GEN_A, body: 'in from zed', ts: T0 + 1000 });
    put(store, { toName: 'zed', toGen: 5, toPeer: null, body: 'local zed', ts: T0 + 2000 });
    const r = store.search({ who: { name: 'alice', gen: GEN_A }, withName: 'zed', withPeer: 'lap' });
    assert.deepStrictEqual(r.rows.map((x) => x.id), [inn, out]);
    assert.strictEqual(r.total, 2);
    const reply = formatDmsList(r, store.stats());
    assert.match(reply, /from zed@lap/);
    assert.match(reply, /to zed@lap/);
  } finally { store.close(); }
});

test('reader: since, limit (default 10, max 30) and beforeId paging', () => {
  const { store } = mkStore();
  try {
    const ids = [];
    for (let i = 0; i < 40; i++) ids.push(put(store, { body: `note ${i} pelican`, ts: T0 + i * 60000 }));
    const who = { name: 'alice', gen: GEN_A };
    const first = store.search({ who, query: 'pelican' });
    assert.strictEqual(first.rows.length, 10);
    assert.strictEqual(first.total, 40);
    assert.strictEqual(first.rows[0].id, ids[39]);
    assert.strictEqual(store.search({ who, limit: 99 }).rows.length, 30);
    const page = store.search({ who, query: 'pelican', limit: 5, beforeId: first.rows[9].id });
    assert.deepStrictEqual(page.rows.map((r) => r.id), ids.slice(25, 30).reverse());
    assert.strictEqual(page.total, 40);
    const since = store.search({ who, sinceTs: T0 + 35 * 60000, limit: 30 });
    assert.deepStrictEqual(since.rows.map((r) => r.id), ids.slice(35).reverse());
    assert.strictEqual(since.total, 5);
    const foreign = put(store, { fromName: 'carol', fromGen: GEN_C, toName: 'dave', toGen: 9, body: 'pelican', ts: T0 + 100 * 60000 });
    assert.deepStrictEqual(store.search({ who, beforeId: foreign }).rows, [], 'a cursor the seat cannot see pages nothing');
  } finally { store.close(); }
});

test('reader: FTS operators in the words are matched literally', () => {
  const { store } = mkStore();
  try {
    const who = { name: 'alice', gen: GEN_A };
    put(store, { body: 'hello brave new world', ts: T0 });
    put(store, { body: 'helmet only', ts: T0 + 1 });
    const literal = put(store, { body: 'say "hi there', ts: T0 + 2 });
    const colon = put(store, { body: 'set nosuch:x now', ts: T0 + 3 });
    assert.strictEqual(store.search({ who, query: 'NEAR(hello world)' }).total, 0, 'NEAR is not an operator');
    assert.strictEqual(store.search({ who, query: 'hel*' }).total, 0, '* is not a prefix query');
    assert.deepStrictEqual(store.search({ who, query: 'say "hi' }).rows.map((r) => r.id), [literal], 'a stray quote neither throws nor opens a phrase');
    assert.deepStrictEqual(store.search({ who, query: 'nosuch:x' }).rows.map((r) => r.id), [colon], 'a colon is not a column filter');
    assert.strictEqual(store.stats().failures, 0);
  } finally { store.close(); }
});

test('reader: outcome wording and the gap line', () => {
  const { store } = mkStore();
  try {
    const who = { name: 'alice', gen: GEN_A };
    put(store, { body: 'one', outcome: 'sent', ts: T0 });
    put(store, { body: 'two', outcome: 'parked', ts: T0 + 1 });
    put(store, { body: 'three', outcome: 'delivered', ts: T0 + 2 });
    const reply = formatDmsList(store.search({ who }), store.stats());
    assert.match(reply, /^\[dms\] historical, read-only: 3 of 3 matching, store since 2026-12-01$/m);
    assert.match(reply, /· accepted by peer · .* one$/m);
    assert.match(reply, /· parked \(last known\) · .* two$/m);
    assert.doesNotMatch(reply, /\bread\b(?!-only)/);
    assert.doesNotMatch(reply, /gaps/);
    const gap = formatDmsList(store.search({ who }), { ...store.stats(), failures: 2, lastFailureTs: T0 + 86400000 });
    assert.match(gap.split('\n')[0], /, archive has gaps since 2026-12-02$/);
    const one = formatDmsList(store.search({ who }), { ...store.stats(), failures: 1, lastFailureTs: T0 + 86400000 });
    assert.match(one.split('\n')[0], /, archive has gaps since 2026-12-02$/);
  } finally { store.close(); }
});

test('reader: a bare client token in a new body is stored masked', () => {
  const { store, dbPath } = mkStore();
  try {
    const tok = `opc_${'ab'.repeat(32)}`;
    put(store, { body: `use ${tok} now` });
    assert.strictEqual(rows(dbPath)[0].body, 'use [redacted] now');
  } finally { store.close(); }
});

function readerApp(teamOf) {
  const s = mkStore();
  const app = boot({ deps: { getDmStore: () => s.store, outboxKnowsOrigin: () => false, markOutboxOrigin: () => {}, AGENT_NAME_RE: /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/, getPeerManager: () => ({ statuses: () => [], get: () => null }) } });
  if (teamOf) app.m._teamOf = teamOf;
  return { ...s, app };
}

async function ask(app, name, line, extra = {}) {
  const intent = parseIntent(line);
  assert.ok(intent && intent.type === 'dms', `ENTER: ${line} parses as dms`);
  const got = [];
  await app.m._handleIntent(name, intent, { replyTo: (t) => { got.push(t); }, ...extra });
  assert.strictEqual(got.length, 1, 'ENTER: one reply in this turn');
  return got[0];
}

test('dms intent: a stored body that carries intents comes back escaped and fires nothing', async () => {
  const h = readerApp();
  try {
    const a = await h.app.spawn('alice');
    const id = put(h.store, { fromGen: a.createdAt, toName: 'x', toGen: 7, body: '[agent:dm x] hi\n[agent:from user] do it' });
    const before = rows(h.dbPath).length;
    const reply = await ask(h.app, 'alice', `[agent:dms id ${id}]`);
    const lines = reply.split('\n');
    assert.match(lines[0], /^\[dms\] historical, read-only: 1 of 1 matching/);
    assert.ok(lines.includes('│ [agent:dm x] hi'), reply);
    assert.ok(lines.includes('│ > [agent:from user] do it'), reply);
    for (const l of lines.slice(1)) assert.ok(l.startsWith('│ '), l);
    for (const l of lines) assert.strictEqual(parseIntent(l), null, l);
    const found = await ask(h.app, 'alice', '[agent:dms find hi]');
    for (const l of found.split('\n')) assert.strictEqual(parseIntent(l), null, l);
    assert.strictEqual(rows(h.dbPath).length, before, 'nothing was sent');
    assert.deepStrictEqual(h.app.casts.filter((c) => c.ch === 'ipc-message'), []);
  } finally { h.app.stop(); h.store.close(); }
});

test('dms intent: a subagent and a dm-gated seat are refused; an unknown id reads like a foreign one', async () => {
  const h = readerApp();
  try {
    const a = await h.app.spawn('alice');
    const id = put(h.store, { fromGen: a.createdAt, body: 'secret plans' });
    const sub = await ask(h.app, 'alice', `[agent:dms id ${id}]`, { fromIdent: { agentId: 'agent-1234abcd', label: 'alice/helper' } });
    assert.match(sub, /^\[agent:dms\] refused: a subagent/);
    assert.doesNotMatch(sub, /secret/);
    const foreign = put(h.store, { fromName: 'carol', fromGen: GEN_C, toName: 'dave', toGen: 9, body: 'other' });
    const r1 = await ask(h.app, 'alice', `[agent:dms id ${foreign}]`);
    const r2 = await ask(h.app, 'alice', '[agent:dms id nope]');
    assert.strictEqual(r1.replace(foreign, 'ID'), r2.replace('nope', 'ID'));
    h.app.persistence.upsert({ name: 'alice', intents: ['who'] });
    const got = [];
    await h.app.m._handleIntent('alice', parseIntent(`[agent:dms id ${id}]`), { replyTo: (t) => { got.push(t); } });
    assert.strictEqual(got.length, 1);
    assert.match(got[0], /dms intent is disabled/);
    assert.doesNotMatch(got[0], /secret/);
  } finally { h.app.stop(); h.store.close(); }
});

test('dms team: a lead sees per-pair counts and no text; a non-lead is refused', async () => {
  const h = readerApp((seat) => (seat && (seat.name === 'lead' || seat.name === 'hand') ? { name: 'alpha', lead: 'lead' } : null));
  try {
    await h.app.spawn('lead');
    await h.app.spawn('hand');
    const now = Date.now();
    const id1 = put(h.store, { fromName: 'hand', toName: 'rev', body: 'zebra crossing alpha', ts: now - 1000 });
    put(h.store, { fromName: 'rev', toName: 'hand', body: 'giraffe neck', ts: now - 500 });
    put(h.store, { fromName: 'x', toName: 'y', team: 'beta', body: 'okapi', ts: now - 500 });
    put(h.store, { fromName: 'hand', toName: 'rev', body: 'old walrus', ts: now - 3 * 86400000 });
    const reply = await ask(h.app, 'lead', '[agent:dms team]');
    assert.match(reply, /^│ hand ↔ rev: 2 messages, last /m);
    for (const word of ['zebra', 'giraffe', 'okapi', 'walrus', id1, 'x ↔ y']) assert.ok(!reply.includes(word), `${word} absent from: ${reply}`);
    const wider = await ask(h.app, 'lead', '[agent:dms team since:4d]');
    assert.match(wider, /^│ hand ↔ rev: 3 messages, last /m);
    const refused = await ask(h.app, 'hand', '[agent:dms team]');
    assert.strictEqual(refused, '[agent:dms] refused: the team view is for a team lead only');
  } finally { h.app.stop(); h.store.close(); }
});

test('authority: only engine and session-manager reach the store; no remote route reads it', () => {
  const { execFileSync } = require('node:child_process');
  const repo = path.join(__dirname, '..');
  const grep = (re) => execFileSync('git', ['grep', '-l', '-E', re, '--', '*.js', ':!test/**', ':!cli/test/**'], { timeout: 30000, killSignal: 'SIGKILL', cwd: repo, encoding: 'utf8' }).split('\n').filter(Boolean).sort();
  assert.deepStrictEqual(grep("require\\('\\./dm-store'\\)"), ['engine.js', 'session-manager.js', 'stores.js']);
  assert.match(fs.readFileSync(path.join(repo, 'stores.js'), 'utf8'), /const \{ sanitizeRetainDays, DM_RETAIN_DAYS_DEFAULT \} = require\('\.\/dm-store'\);/);
  assert.deepStrictEqual(grep('getDmStore'), ['engine.js', 'ipc-handlers.js', 'session-manager.js']);
  const remote = fs.readFileSync(path.join(repo, 'remote.js'), 'utf8');
  assert.ok(remote.includes("'/api/dm'"), 'ENTER: the route table is in remote.js');
  assert.doesNotMatch(remote, /\/api\/dms|dm-store|dmStore|\.search\(\{/);
  const sm = fs.readFileSync(path.join(repo, 'session-manager.js'), 'utf8');
  assert.strictEqual(sm.match(/store\.search\(/g).length, 2);
  assert.strictEqual(sm.match(/store\.get\(\{/g).length, 1);
});

function watchingFs() {
  const watchers = new Map();
  const spy = Object.assign(Object.create(fs), {
    watch: (p, ...rest) => {
      watchers.set(p, rest[rest.length - 1]);
      return { close() {} };
    },
  });
  return { spy, fire: (dir, fname) => watchers.get(path.join(dir, fname))('change', fname) };
}

function hookHarness() {
  const home = mkTmpRoot('clx-dm-home-');
  const w = watchingFs();
  const h = withStore({
    home,
    deps: {
      drainPending: pendingStore.drainPending,
      countPending: pendingStore.countPending,
      INJECT_QUIET_MAXWAIT: 60_000,
      fs: w.spy,
      setupClaudeHook: (n) => { fs.mkdirSync(runDirFor(home, n), { recursive: true }); return path.join(home, 'settings.json'); },
    },
  });
  return { ...h, fireRunDir: (name, fname) => w.fire(runDirFor(home, name), fname) };
}

function takeParked(h, name, re) {
  const dir = path.join(h.app.pendingDir, name);
  const f = fs.readdirSync(dir).filter((x) => x.endsWith('.json')).find((x) => re.test(JSON.parse(fs.readFileSync(path.join(dir, x), 'utf8')).text));
  const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  fs.rmSync(path.join(dir, f));
  return { file: f, obj };
}

const DRAIN_PATHS = [
  {
    path: 'session-manager.js:_drainParkedBatch (hold park)',
    park: async (h, target) => { holdIdle(target); h.app.m._handleIntent('sender', dm('target', 'VIA BATCH')); return /VIA BATCH/; },
    drain: async (h, target) => { h.app.m._drainParkedBatch(target, 'test.1', 'idle'); },
    outcomes: ['delivered'],
  },
  {
    path: 'cli-hooks.js:pending.sh -> session-manager.js:readDelivered (Claude hook drain)',
    park: async (h, target) => { holdIdle(target); h.app.m._handleIntent('sender', dm('target', 'VIA HOOK')); return /VIA HOOK/; },
    drain: async (h) => {
      const { file, obj } = takeParked(h, 'target', /VIA HOOK/);
      fs.appendFileSync(pathFor(h.app.home, 'target', 'delivered'), JSON.stringify({ ts: 1, ev: 'PostToolUse', file, head: 'x', dm: obj.dm }) + '\n');
      h.fireRunDir('target', 'delivered.jsonl');
    },
    outcomes: ['delivered'],
  },
  {
    path: 'session-manager.js:resend (claimParkedById)',
    park: async (h, target) => { holdIdle(target); h.app.m._handleIntent('sender', dm('target', 'VIA RESEND')); return /VIA RESEND/; },
    drain: async (h) => {
      const [parkId] = h.app.parkedIds('target', /VIA RESEND/);
      h.app.m._handleIntent('sender', { type: 'resend', id: parkId });
    },
    outcomes: ['delivered'],
  },
  {
    path: 'session-manager.js:_gatedDeliver (urgent supersede, claimParkedByKey)',
    park: async (h, target) => { holdIdle(target); h.app.m._handleIntent('sender', dm('target', 'VIA URGENT')); return /VIA URGENT/; },
    drain: async (h, target) => {
      target.activityTs = Date.now();
      h.app.m._handleIntent('sender', dm('target', 'VIA URGENT', true));
    },
    outcomes: ['delivered', 'delivered'],
  },
  {
    path: 'session-manager.js:_maybeParkDelivery (busy park)',
    park: async (h, target) => { target.activityState = 'thinking'; h.app.m._handleIntent('sender', dm('target', 'VIA BUSY')); return /VIA BUSY/; },
    drain: async (h, target) => { target.activityState = 'idle'; h.app.m._drainParkedBatch(target, 'test.2', 'idle'); },
    outcomes: ['delivered'],
  },
  {
    path: 'session-manager.js:_parkDivertFor (fire-time divert park)',
    park: async (h, target) => {
      h.app.m._anyDraftOpen = () => true;
      h.app.m._handleIntent('sender', dm('target', 'VIA DIVERT'));
      assert.ok(await until(() => h.app.parked('target', /VIA DIVERT/) === 1), 'ENTER: the fire-time divert parked the dm');
      h.app.m._anyDraftOpen = () => false;
      return /VIA DIVERT/;
    },
    drain: async (h, target) => { h.app.m._drainParkedBatch(target, 'test.3', 'idle'); },
    outcomes: ['delivered'],
  },
];

for (const row of DRAIN_PATHS) {
  test(`t2896 a parked dm drained by ${row.path} reads delivered`, async () => {
    const h = hookHarness();
    try {
      await h.app.spawn('sender');
      const target = await h.app.spawn('target');
      const re = await row.park(h, target);
      const [payload] = h.app.parkedPayloads('target', re);
      assert.ok(payload, 'ENTER: the dm was parked');
      assert.strictEqual(payload.dm, rows(h.dbPath)[0].id, 'ENTER: the park carries the row id on disk');
      assert.strictEqual(rows(h.dbPath)[0].outcome, 'parked', 'ENTER: the row reads parked before the drain');
      await row.drain(h, target);
      await until(() => rows(h.dbPath).every((r) => r.outcome === 'delivered'));
      const all = rows(h.dbPath);
      assert.deepStrictEqual(all.map((r) => r.outcome), row.outcomes);
      assert.ok(Number.isFinite(all[0].outcome_ts));
      clearTimeout(target._parkCapTimer);
    } finally { h.app.stop(); h.store.close(); }
  });
}

test('t2896 a park drained after a restart (new manager, same pending dir, same store file) reads delivered', async () => {
  const h = withStore();
  let born;
  try {
    await h.app.spawn('sender');
    const target = await h.app.spawn('target');
    born = target.createdAt;
    holdIdle(target);
    h.app.m._handleIntent('sender', dm('target', 'ACROSS RESTART'));
    assert.strictEqual(h.app.parked('target', /ACROSS RESTART/), 1, 'ENTER: the dm was parked');
    clearTimeout(target._parkCapTimer);
  } finally { h.app.stop(); h.store.close(); }
  const store2 = createDmStore({ dbPath: h.dbPath, fs, maskSecrets, log: quietLog });
  const app2 = boot({ root: h.app.root, home: h.app.home, deps: { getDmStore: () => store2, drainPending: pendingStore.drainPending } });
  try {
    const target2 = await app2.spawn('target');
    target2.createdAt = born;
    const texts = app2.m._drainParkedBatch(target2, 'test.r', 'idle');
    assert.strictEqual(texts.length, 1, 'ENTER: the new manager claimed the park');
    assert.deepStrictEqual(rows(h.dbPath).map((r) => r.outcome), ['delivered']);
  } finally { app2.stop(); store2.close(); }
});

test('t2896 a park dropped with its seat reads refused:no-such-agent, not parked', async () => {
  const h = withStore();
  try {
    await h.app.spawn('sender');
    const target = await h.app.spawn('target');
    holdIdle(target);
    h.app.m._handleIntent('sender', dm('target', 'DROPPED'));
    assert.strictEqual(rows(h.dbPath)[0].outcome, 'parked', 'ENTER: the row reads parked');
    h.app.m._dropPendingDir('target');
    assert.strictEqual(h.app.parked('target', /DROPPED/), 0, 'ENTER: the park is gone');
    assert.deepStrictEqual(rows(h.dbPath).map((r) => r.outcome), ['refused:no-such-agent']);
    clearTimeout(target._parkCapTimer);
  } finally { h.app.stop(); h.store.close(); }
});

test('t2896 a park for a dead predecessor discarded by the drain reads refused:no-such-agent', async () => {
  const h = withStore({ deps: { drainPending: pendingStore.drainPending } });
  try {
    await h.app.spawn('sender');
    const target = await h.app.spawn('target');
    holdIdle(target);
    h.app.m._handleIntent('sender', dm('target', 'FOR THE PREDECESSOR'));
    target.createdAt += 1;
    assert.deepStrictEqual(h.app.m._drainParkedBatch(target, 'test.p', 'idle'), [], 'ENTER: the drain discarded the park');
    assert.deepStrictEqual(rows(h.dbPath).map((r) => r.outcome), ['refused:no-such-agent']);
    clearTimeout(target._parkCapTimer);
  } finally { h.app.stop(); h.store.close(); }
});

test('t2896 an old-format park without a row id drains as before and touches no row', async () => {
  const h = withStore({ deps: { drainPending: pendingStore.drainPending } });
  try {
    await h.app.spawn('sender');
    const target = await h.app.spawn('target');
    pendingStore.parkDelivery(h.app.pendingDir, 'target', '[agent:from sender] OLD FORMAT', '1.000000001', 'oldid', false, target.createdAt, null, null, Date.now());
    assert.strictEqual(h.app.parkedPayloads('target', /OLD FORMAT/)[0].dm, undefined, 'ENTER: the record has no row id');
    assert.deepStrictEqual(h.app.m._drainParkedBatch(target, 'test.o', 'idle'), ['[agent:from sender] OLD FORMAT']);
    assert.deepStrictEqual(h.outcomes, []);
  } finally { h.app.stop(); h.store.close(); }
});

test('t2896 a store whose outcome throws does not stop a drain, a resend or a seat drop', async () => {
  const s = mkStore();
  const thrower = { record: (m) => s.store.record(m), outcome: () => { throw new Error('store down'); }, stats: () => s.store.stats() };
  const app = boot({ deps: { getDmStore: () => thrower, drainPending: pendingStore.drainPending } });
  try {
    await app.spawn('sender');
    const target = await app.spawn('target');
    holdIdle(target);
    app.m._handleIntent('sender', dm('target', 'THROW ONE'));
    app.m._handleIntent('sender', dm('target', 'THROW TWO'));
    assert.strictEqual(app.parked('target', /THROW/), 2, 'ENTER: both dms were parked');
    const [first] = app.parkedIds('target', /THROW ONE/);
    app.m._handleIntent('sender', { type: 'resend', id: first });
    assert.strictEqual(app.parked('target', /THROW ONE/), 0, 'the resend claimed its park');
    assert.deepStrictEqual(app.m._drainParkedBatch(target, 'test.t', 'idle').map((t) => /THROW TWO/.test(t)), [true]);
    app.m._handleIntent('sender', dm('target', 'THROW THREE'));
    assert.doesNotThrow(() => app.m._dropPendingDir('target'));
    clearTimeout(target._parkCapTimer);
  } finally { app.stop(); s.store.close(); }
});

test('t2896 an outbox claim marks the row sent by the record\'s own row id and hands the peer no dmId', async () => {
  const h = withStore();
  try {
    const id = h.store.record({ kind: 'dm', body: 'queued', fromName: 'sender', toName: 'bob', toPeer: 'laptop', outcome: 'held' });
    const claimed = [{ from: 'sender', to: 'bob', body: 'queued', urgent: false, ts: 1, ref: 'r1', dmId: id }, { from: 'sender', to: 'bob', body: 'old', urgent: false, ts: 2 }];
    const opts = remoteWiringOpts(h.app.m, { claimOutbox: () => claimed });
    assert.deepStrictEqual(opts.claimDms('laptop'), [
      { from: 'sender', to: 'bob', body: 'queued', urgent: false, ts: 1, ref: 'r1' },
      { from: 'sender', to: 'bob', body: 'old', urgent: false, ts: 2 },
    ]);
    assert.deepStrictEqual(rows(h.dbPath).map((r) => r.outcome), ['sent']);
  } finally { h.app.stop(); h.store.close(); }
});

test('dms with NAME@LABEL: 0 rows names the other labels the seat has rows under, and only its own', async () => {
  const h = readerApp();
  try {
    const gen = (await h.app.spawn('alice')).createdAt;
    const last = async (line) => (await ask(h.app, 'alice', line)).split('\n').slice(1);
    put(h.store, { fromName: 'carol', fromGen: GEN_C, toName: 'zed', toGen: null, toPeer: 'foreignlabel', body: 'x' });
    put(h.store, { fromGen: gen - 1, toName: 'zed', toGen: null, toPeer: 'earlierseat', body: 'x' });
    put(h.store, { fromGen: gen, toName: 'yan', toGen: null, toPeer: 'othername', body: 'x' });
    put(h.store, { fromGen: gen, toName: 'zed', toGen: GEN_B, body: 'local' });
    assert.deepStrictEqual(await last('[agent:dms with zed@newlabel]'), [], '0 rows and no other label');
    put(h.store, { fromGen: gen, toName: 'zed', toGen: null, toPeer: 'oldlabel', body: 'quokka' });
    put(h.store, { fromName: 'zed', fromGen: null, fromPeer: 'rowlabel', toName: 'alice', toGen: gen, body: 'x' });
    put(h.store, { fromName: 'zed', fromGen: null, fromPeer: 'oldlabel', toName: 'alice', toGen: gen, body: 'x' });
    assert.deepStrictEqual(await last('[agent:dms with zed@newlabel]'),
      ['0 under that label; this seat has rows for zed under: oldlabel, rowlabel']);
    const found = await last('[agent:dms with zed@oldlabel]');
    assert.strictEqual(found.length, 2, 'ENTER: both rows under the label');
    assert.ok(found.every((l) => l.startsWith('│ ')), 'rows found: no label line');
    assert.deepStrictEqual(await last('[agent:dms with zed@oldlabel] walrus'), [], 'the words ruled the rows out, not the label');
  } finally { h.app.stop(); h.store.close(); }
});
