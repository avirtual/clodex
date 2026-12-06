'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { createSessionManager } = require('../session-manager');
const { pathFor, runDirFor } = require('../clodex-paths');
const { buildIpcPrompt } = require('../ipc-prompt');
const { intentEnabled } = require('../intent-catalog');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const GRAMMAR = 'A long intent body (dm, sub, shout, task add/respec/reject/done — over 800 bytes) is delivered in full and then filed under';

function mkManager({ spill = false, backend = null } = {}) {
  const root = mkTmpRoot('clx-spillgate-');
  const store = new Map();
  const persistence = {
    list: () => [...store.values()],
    get: (n) => store.get(n) || null,
    upsert: (e) => store.set(e.name, { ...(store.get(e.name) || {}), ...e }),
    remove: (n) => store.delete(n),
    setSessionId: () => {},
  };
  const registered = [];
  const prompts = [];
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    fs, path, pathFor, runDirFor,
    PENDING_DIR: path.join(root, 'pending'),
    MSG_DIR: path.join(root, 'messages'),
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    getPersistence: () => persistence,
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({ spillTickets: spill, spillMessages: spill, spillProse: spill }) }),
    resolveProxyBase: () => null,
    normalizeProxyBase: (v) => v,
    resolveProxyAgentId: () => null,
    lastTranscriptWrite: () => null,
    memoryStore: { list: () => [] },
    composeDigest: () => null,
    registry: { register: () => {}, unregister: () => {} },
    Transport: class { start() {} stop() {} },
    JsonlWatcher: class { start() {} stop() {} },
    pty: { spawn: () => ({ onData() {}, onExit() {}, pid: 999 }) },
    os: tmpHomeOs(),
    notifyOS: () => {},
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    WIRE_SHADOW: true,
    WIRE_INTENTS_LIVE: true,
    setupClaudeHook: () => {},
    setupCodexHook: () => {},
    cleanupClaudeHook: () => {}, cleanupCodexHook: () => {}, cleanupSkills: () => {}, cleanupAgentPlugin: () => {},
    buildIpcPrompt, writeClaudeDigestFile: () => false,
    getEnvScopes: () => ({
      all: () => ({
        global: backend ? { CLAUDE_CODE_USE_BEDROCK: '1' } : {},
        workspaces: {},
      }),
    }),
    getUserDataPath: () => root,
    resolveTeam: () => null,
    strictMcpReason: () => null,
    scrubInheritedClaudeMarkers: (e) => e,
    resolveSystemPromptFile: () => null,
    mergeClaudeSystemPrompt: (a, ipcPrompt) => { prompts.push(ipcPrompt); return { cleaned: [...a], append: null }; },
    readAppendBodies: () => [],
    pluginGrammarLines: () => [],
    intentEnabled,
    getAgentLibrary: () => ({ list: () => [] }),
    unionEnabled: () => [],
    writeAgentPlugin: () => null, effectiveInjectedAgents: () => [],
    deliverSkills: () => null, skillDeliveryProviders: () => ['claude', 'codex'],
    effectiveInjectedSkills: () => [],
    unresolvedSubagentRefs: () => [],
    bakePrompt: () => '',
    nextIncarnation: () => 1,
    memLoad: { noteDigest: () => {}, noteSession: () => {} },
    tiersOf: () => ({}),
    arm: { onContextReset: () => {} },
  });
  const m = new SessionManager();
  m._sendToSession = () => {};
  m._broadcast = () => {};
  m._ensureWire = async () => ({
    registerAgent: (name, opts) => {
      registered.push({ name, spill: (opts && opts.spill) || null });
      return 'http://127.0.0.1:9/wire';
    },
  });
  const stop = (name) => {
    const s = m.sessions.get(name);
    if (!s) return;
    try { if (s.sentinel) s.sentinel.stop(); } catch {}
    try { if (s.watcher) s.watcher.stop(); } catch {}
    try { if (s.ctxWatcher) s.ctxWatcher.close(); } catch {}
    clearTimeout(s._bootDrainTimer);
  };
  return { m, persistence, registered, prompts, root, stop };
}

function spawn(m, name, intents = null) {
  return m.create(name, 'claude', os.tmpdir(), [], null, 'ws', null, false, null,
    [], [], [], [], [], null, [], [], intents, null, true, false);
}

test('a Claude seat spawned with the setting OFF still registers spill on the wire', async () => {
  const h = mkManager({ spill: false });
  try {
    await spawn(h.m, 'seat');
    assert.equal(h.registered.length, 1, 'ENTER: the spawn reached the wire registration');
    const spill = h.registered[0].spill;
    assert.ok(spill, 'the registration is no longer gated on the setting — the proxy gates per request');
    assert.equal(spill.root, h.root);
    assert.deepEqual([...spill.verbs].sort(),
      ['dm', 'shout', 'sub', 'task.add', 'task.done', 'task.reject', 'task.respec']);
  } finally { h.stop('seat'); }
});

test('the grammar line is in the prompt with the setting OFF, so a flip changes no bytes', async () => {
  const off = mkManager({ spill: false });
  const on = mkManager({ spill: true });
  try {
    await spawn(off.m, 'seat');
    await spawn(on.m, 'seat');
    assert.ok(off.prompts[0].includes(GRAMMAR),
      'the prompt is captured at spawn and replayed on clear/compact, so it must not track the setting');
    assert.ok(off.prompts[0].includes('The first two after each compact stay in your transcript in full; later ones keep the head line followed by a runtime note; the note is never a body, so none needs re-sending'));
    assert.ok(off.prompts[0].includes('Always write the full body yourself; never write a delivery confirmation.'),
      'the paragraph names no token and no form: the pointer shape it used to teach is what the seats copied');
    assert.ok(off.prompts[0].includes('Only a complete intent acts: prose describing an action performs nothing, and Clodex\'s edits to your history are never a request form.'),
      'the two anchors: prose performs nothing, and a history edit is never a request form');
    assert.ok(!/receipt/.test(off.prompts[0]),
      'the word is gone with the shape: the receipt sentence was the counter-example seats imitated');
    assert.ok(!off.prompts[0].includes('@spill'), 'no pointer token anywhere in the prompt');
    assert.ok(off.prompts[0].includes(
      'On a machine-input turn, prose after your last intent (or a reply with none) is filed the same '
      + 'way past 800 bytes, with a `[clodex] … filed at …` note.'),
    'and that its trailing prose on an injected turn goes the same way, so a pointer where its '
    + 'sign-off was does not read as the wire having eaten something');
    const norm = (s, r) => s.split(r).join('<root>');
    assert.equal(norm(off.prompts[0], off.root), norm(on.prompts[0], on.root),
      'flipping the setting changes zero prompt bytes');
  } finally { off.stop('seat'); on.stop('seat'); }
});

test('a Bedrock seat registers spill: null and carries no grammar line', async () => {
  const h = mkManager({ spill: true, backend: 'bedrock' });
  try {
    await spawn(h.m, 'seat');
    assert.equal(h.registered.length, 1);
    assert.equal(h.registered[0].spill, null,
      'a tee-blind seat never reaches the wire, so arming it would promise a rewrite that cannot happen');
    assert.ok(!h.prompts[0].includes(GRAMMAR));
  } finally { h.stop('seat'); }
});

test('a seat whose stored allowlist still says notify-user is armed and prompted for shout', async () => {
  const h = mkManager({ spill: true });
  try {
    await spawn(h.m, 'seat', ['dm', 'who', 'notify-user', 'context', 'exec', 'remind', 'file', 'spawn', 'memory', 'resend']);
    assert.equal(h.registered.length, 1, 'ENTER: the spawn reached the wire registration');
    assert.ok([...h.registered[0].spill.verbs].includes('shout'),
      't1016 renamed the catalog key with no alias, but `intents` is stored capability DATA that '
      + 'every pre-flag-day seat and ~/.clodex/teams template still spells the old way; without the '
      + 'legacy mapping the wire is unarmed here and a long note is emitted whole');
    assert.ok(h.prompts[0].includes('[agent:shout] message'),
      'and the same stale data decides whether the seat is even told the verb exists');
  } finally { h.stop('seat'); }
});

test('a seat that really gated the inbox note off keeps it off', async () => {
  const h = mkManager({ spill: true });
  try {
    await spawn(h.m, 'seat', ['dm', 'who']);
    assert.equal(h.registered.length, 1, 'ENTER: the spawn reached the wire registration');
    assert.ok(!(h.registered[0].spill.verbs || []).includes('shout'),
      'the canonicalisation must not become a blanket grant, or the flag day silently RE-ENABLES '
      + 'the channel on every seat whose operator deliberately switched it off');
    assert.ok(!h.prompts[0].includes('[agent:shout] message'));
  } finally { h.stop('seat'); }
});

function spillShape(spill) {
  return { ...spill, verbs: [...spill.verbs].sort(), turnInjected: typeof spill.turnInjected };
}

test('a loop-minted seat (persisted ephemeral: true) registers spill with examples: 1', async () => {
  const h = mkManager({ spill: true });
  try {
    h.persistence.upsert({ name: 'seat', ephemeral: true });
    await spawn(h.m, 'seat');
    assert.equal(h.registered.length, 1, 'ENTER: the spawn reached the wire registration');
    assert.deepStrictEqual(spillShape(h.registered[0].spill), {
      root: h.root,
      verbs: ['dm', 'shout', 'sub', 'task.add', 'task.done', 'task.reject', 'task.respec'],
      turnInjected: 'function',
      examples: 1,
    });
  } finally { h.stop('seat'); }
});

test('a standing seat (no ephemeral record) registers spill with examples: 2', async () => {
  const h = mkManager({ spill: true });
  try {
    await spawn(h.m, 'seat');
    assert.equal(h.registered.length, 1, 'ENTER: the spawn reached the wire registration');
    assert.deepStrictEqual(spillShape(h.registered[0].spill), {
      root: h.root,
      verbs: ['dm', 'shout', 'sub', 'task.add', 'task.done', 'task.reject', 'task.respec'],
      turnInjected: 'function',
      examples: 2,
    });
  } finally { h.stop('seat'); }
});
