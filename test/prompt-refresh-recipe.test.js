'use strict';

// refreshPrompt() must produce the SAME BYTES create() would, and this file is
// the only place that runs its body.
//
// The bug this pins shipped and survived a 3530-green suite. refreshPrompt was a
// SECOND copy of create()'s prompt assembly, and it had already drifted two ways:
// it ignored CLODEX_DISABLE_IPC_PROMPT (shipped config — the reviewer seat
// template sets it) and dropped extraArgs. The reason nothing caught it is that
// the existing tests for the refresh stub the method to assert call ORDER, so its
// body never executed. Order tests are in test/hint-arm.test.js; BYTES are here.
//
// Divergence is a phantom delta at every reset: refreshPrompt diffs the frozen
// prompt against ITS bytes, so if those are not create()'s, every compact hands
// the agent a diff describing a change that never happened.
//
// Real deps throughout (real ipc-prompt, real argv-merge, real cache module, real
// generated hook). A fake in the assembly path here would test the fake, and a
// fake is precisely what a byte-equality claim cannot tolerate.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSessionManager } = require('../session-manager');
const { createCliHooks } = require('../cli-hooks');
const { pathFor, runDirFor, claudeProjectSlug } = require('../clodex-paths');
const { bakePrompt, promptCacheDir, readCache, cachePathFor, ipcDelta, DELTA_HEADER } = require('../ipc-prompt-cache');
const { mergeSessionEnv } = require('../env-scopes');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

function tmp() { return mkTmpRoot('clodex-refresh-'); }

// The prompt-assembly deps are REAL; only the world outside it (pty, transport,
// watcher, os notifications) is stubbed. That split is the point of the file.
function mkManager(root, { sysFile = null } = {}) {
  const persisted = new Map();
  const watchers = [];
  const spawns = [];
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    PENDING_DIR: path.join(root, 'pending'),
    MSG_DIR: path.join(root, 'messages'),
    fs, path, os: tmpHomeOs(),
    pathFor, runDirFor,
    // --- the recipe, all real ---
    buildIpcPrompt: require('../ipc-prompt').buildIpcPrompt,
    mergeClaudeSystemPrompt: require('../argv-merge').mergeClaudeSystemPrompt,
    // The ASSEMBLY above is real; these two are inputs to it and live in
    // engine.js (prompt-library readers, not importable standalone). Stubbing an
    // input is safe — what a byte-equality claim cannot tolerate is a fake in the
    // assembly, and there is none. No test here passes appendPromptFiles, and the
    // system file goes to the CLI as a path, so neither stub hides an assembly step.
    readAppendBodies: () => [],
    resolveSystemPromptFile: () => sysFile,
    probeClodentVersion: () => 'clodent 0.5.2\n',
    pluginGrammarLines: () => [],
    bakePrompt, promptCacheDir, readCache,
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    // --- the world ---
    getPersistence: () => ({
      list: () => [...persisted.values()],
      get: (n) => persisted.get(n) || null,
      upsert: (e) => persisted.set(e.name, { ...(persisted.get(e.name) || {}), ...e }),
      remove: (n) => persisted.delete(n),
      setSessionId: () => {},
      markDigested: () => {},
    }),
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getEnvScopes: () => ({ all: () => ({ global: {}, workspaces: {} }) }),
    getAgentLibrary: () => ({ list: () => [], get: () => null }),
    getPromptLibrary: () => ({ list: () => [], get: () => null }),
    getPluginHooks: () => null,
    getPeerManager: () => null,
    getRemindScheduler: () => null,
    getNotifications: () => null,
    getTemplates: () => ({ list: () => [] }),
    getUserDataPath: () => root,
    resolveProxyBase: () => null,
    resolveProxyAgentId: ({ name }) => `clodex-${name}-test`,
    normalizeProxyBase: (v) => v,
    lastTranscriptWrite: () => null,
    memoryStore: { list: () => [], get: () => null },
    memoryLoad: require('../memory-load').createMemoryLoad({}),
    composeDigest: () => null,
    digestTiers: require('../memory-store').digestTiers,
    isDigested: () => true,
    registry: { register: () => {}, unregister: () => {} },
    Transport: class { static async isSocketLive() { return false; } start() {} stop() {} },
    JsonlWatcher: class {
      constructor(name, onText, onSessionId, onActivity, onCompactSummary) {
        watchers.push({ name, onSessionId, onCompactSummary });
      }
      start() {} stop() {}
    },
    pty: { spawn: (_cmd, args) => (spawns.push({ args: [...args] }), { onData() {}, onExit() {}, pid: 999, write: () => {} }) },
    notifyOS: () => {},
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    // The REAL generated hook — its SessionStart script is half of the
    // clear/compact contract these tests exercise.
    setupClaudeHook: (name) => createCliHooks({
      REGISTRY_DIR: root,
      memoryStore: { list: () => [] },
      getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
      nodeInterp: process.execPath,
    }).setupClaudeHook(name),
    setupCodexHook: () => {},
    cleanupClaudeHook: () => {}, cleanupCodexHook: () => {}, cleanupSkills: () => {}, cleanupAgentPlugin: () => {},
    writeClaudeDigestFile: () => true,
    teeBlindBackend: () => null,
    readEffectiveClaudeEnv: () => ({}),
    // The REAL merge, so `env` rides in as SESSION env — the scope a spawn
    // template actually uses to set CLODEX_DISABLE_IPC_PROMPT. A stub that
    // ignored its arguments would make the flag invisible to create() and the
    // disable half of these tests would pass without ever exercising it.
    mergeSessionEnv,
    resolveTeam: () => null,
    strictMcpReason: () => null,
    scrubInheritedClaudeMarkers: (e) => e,
    writeAgentPlugin: () => null, effectiveInjectedAgents: () => [],
    effectiveInjectedSkills: () => [],
    unresolvedSubagentRefs: () => [],
    deliverSkills: () => null, skillDeliveryProviders: () => ['claude', 'codex'],
    whichBin: () => null,
    codexStatusLineArg: () => [],
    mergeCodexInstructions: (a) => ({ cleaned: [...a], append: null }),
    randBase36: () => 'abc123',
    spillToFile: () => null,
    enqueueOutbox: () => {},
    drainPending: () => [],
    countPending: () => 0,
    peekPending: () => [],
    hasActivePending: () => false,
    isAlive: () => false,
    scheduleTrayRefresh: () => {},
    refreshAppMenu: () => {},
    refreshTrayMenu: () => {},
    findProjectRoot: () => null,
    AGENT_NAME_RE: /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/,
    execBodyCap: () => 4096,
    unionEnabled: require('../scope-util').unionEnabled,
    intentEnabled: require('../intent-catalog').intentEnabled,
    withoutPrivilegedIntentsFor: require('../intent-registry').withoutPrivilegedIntentsFor,
    bodyModeFor: require('../intent-registry').bodyModeFor,
    intentEnabledFor: require('../intent-registry').intentEnabledFor,
    intentEnabledForSeat: require('../intent-registry').intentEnabledForSeat,
    pluginRowFor: require('../intent-registry').pluginRowFor,
    validIntentNames: require('../intent-registry').validIntentNames,
    fencedLines: require('../intent-scanner').fencedLines,
    isHumanPtyInput: require('../proxy-util').isHumanPtyInput,
    draftChunkSignal: require('../proxy-util').draftChunkSignal,
    InjectQueue: require('../inject-queue').InjectQueue,
    isInjectInFlight: require('../inject-queue').isInjectInFlight,
    canFireCompact: require('../inject-queue').canFireCompact,
    INJECT_BOOT_MAXWAIT: 0, INJECT_QUIET_MAXWAIT: 0, INJECT_QUIET_MS: 0,
    SHORT_TEXT_DELAY: 0, LONG_TEXT_DELAY: 0, LONG_TEXT_THRESHOLD: 1e9,
    COMPACT_CONTINUATION_DELAY: 0, INJECT_HOLD_TIMEOUT: 0,
  });
  const m = new SessionManager();
  m._sendToSession = () => {};
  m._broadcast = () => {};
  const stop = (name) => {
    const s = m.sessions.get(name);
    if (!s) return;
    try { if (s.watcher) s.watcher.stop(); } catch {}
    // create() opens an fs.watch on run/<name>/ for the ctx-reminder. It is a
    // live libuv handle, so leaving it open does not fail a test — it hangs the
    // whole FILE after the last assertion passes.
    try { if (s.ctxWatcher) s.ctxWatcher.close(); } catch {}
    clearTimeout(s._bootDrainTimer);
    clearTimeout(s._injectFlushRetry);
    clearTimeout(s._compactValveTimer);
  };
  return { m, watchers, spawns, stop, persisted };
}

async function spawn(h, name, extraArgs = [], sessionEnv = null) {
  await h.m.create(name, 'claude', os.tmpdir(), extraArgs, null, 'ws',
    null, false, null, [], [], [], [], [], null, [], [], null, sessionEnv);
  assert.ok(h.m.sessions.get(name), 'ENTER: create() must have put a session in the map');
  return h.m.sessions.get(name);
}

// The bytes create() actually wrote — the ground truth every claim below compares
// against. Read from disk rather than recomputed, so a test cannot agree with a
// recomputation that is itself the drifted copy.
function bakedBytes(root, name) {
  return fs.readFileSync(pathFor(root, name, 'appendPrompt'), 'utf8');
}

// --- recipe equality: the refresh is a NO-OP when nothing changed ---

for (const [label, extraArgs, env] of [
  ['a plain seat', [], null],
  ['a seat with extraArgs --append-system-prompt', ['--append-system-prompt', 'EXTRA-SEAT-TEXT'], null],
  ['a seat with CLODEX_DISABLE_IPC_PROMPT=1', [], { CLODEX_DISABLE_IPC_PROMPT: '1' }],
  ['both at once', ['--append-system-prompt', 'EXTRA-SEAT-TEXT'], { CLODEX_DISABLE_IPC_PROMPT: '1' }],
]) {
  test(`recipe: refreshPrompt on ${label} with NOTHING changed is a no-op`, async () => {
    const root = tmp(), name = 'rx';
    const h = mkManager(root);
    try {
      await spawn(h, name, extraArgs, env);
      const born = bakedBytes(root, name);
      assert.strictEqual(readCache(root, name, 'session'), born,
        'ENTER: create() must have baked session.md to the same bytes it wrote to append-prompt.md');

      const changed = h.m.refreshPrompt(name, 'test');

      assert.strictEqual(changed, false,
        `refreshPrompt must return false for ${label}: it hit the "already current" guard, which is only reachable when its recipe reproduces create()'s bytes exactly. A true here means the two recipes disagree, and the disagreement is now written into session.md forever`);
      assert.strictEqual(bakedBytes(root, name), born, 'and the prompt file is untouched');
      assert.strictEqual(readCache(root, name, 'session'), born, 'and session.md is untouched');
      assert.ok(!fs.existsSync(cachePathFor(root, name, 'delta')),
        'and no phantom delta is staged — a diff describing recipe-vs-recipe is one the agent can never absorb');
    } finally { h.stop(name); }
  });
}

test('recipe: the disable flag and extraArgs are actually LOAD-BEARING in the compared bytes', async () => {
  // Guards the four no-op tests above from passing vacuously. If the flag and the
  // extra text made no difference to the baked bytes, "identical" would be true
  // for reasons that have nothing to do with the recipes agreeing.
  const a = tmp(), b = tmp(), c = tmp();
  const ha = mkManager(a), hb = mkManager(b), hc = mkManager(c);
  try {
    await spawn(ha, 'rx');
    await spawn(hb, 'rx', [], { CLODEX_DISABLE_IPC_PROMPT: '1' });
    await spawn(hc, 'rx', ['--append-system-prompt', 'EXTRA-SEAT-TEXT']);
    const plain = bakedBytes(a, 'rx');
    assert.ok(plain.includes('[agent:dm TARGET]'),
      'the plain seat carries the IPC protocol');
    assert.ok(!bakedBytes(b, 'rx').includes('[agent:dm TARGET]'),
      'CLODEX_DISABLE_IPC_PROMPT=1 removes it — so a refresh that ignored the flag would write a ~9KB protocol into a lean seat');
    assert.ok(bakedBytes(c, 'rx').includes('EXTRA-SEAT-TEXT'),
      'extraArgs text lands in the baked prompt — so a refresh that dropped extraArgs would delete it');
  } finally { ha.stop('rx'); hb.stop('rx'); hc.stop('rx'); }
});

test('recipe: the profile grammar row is baked only for a Claude assistant seat', async () => {
  const ROW = '[agent:profile set <key>]';
  const a = tmp(), b = tmp();
  const ha = mkManager(a), hb = mkManager(b);
  try {
    ha.persisted.set('rx', { name: 'rx', class: 'assistant' });
    await spawn(ha, 'rx');
    await spawn(hb, 'rx');
    assert.ok(bakedBytes(a, 'rx').includes(ROW), 'the assistant seat carries the profile row');
    assert.ok(!bakedBytes(b, 'rx').includes(ROW), 'a non-assistant Claude seat does not');
  } finally { ha.stop('rx'); hb.stop('rx'); }
});

test('recipe: a first spawn from an assistant template, with no prior record, bakes the profile row', async () => {
  const root = tmp();
  const h = mkManager(root);
  fs.mkdirSync(path.join(root, 'library', 'templates'), { recursive: true });
  const tpl = path.join(root, 'library', 'templates', 'asst-tpl.json');
  fs.writeFileSync(tpl, JSON.stringify({ type: 'claude', cwd: os.tmpdir(), class: 'assistant' }));
  const replies = [];
  h.m._injectText = (_s, t) => replies.push(t);
  try {
    assert.strictEqual(h.persisted.get('fresh'), undefined, 'ENTER: no record before the spawn');
    h.m._handleSpawnIntent({ name: 'lead', cwd: os.tmpdir(), workspaceId: 'ws', type: 'claude' }, { name: 'fresh', template: tpl });
    for (let i = 0; i < 50 && !h.m.sessions.get('fresh'); i++) await new Promise((r) => setImmediate(r));
    assert.ok(h.m.sessions.get('fresh'), `ENTER: the spawn handler created the seat: ${replies.join(' | ')}`);
    assert.ok(bakedBytes(root, 'fresh').includes('[agent:profile set <key>]'), 'the first lifetime carries the profile row');
  } finally { h.stop('fresh'); }
});

test('recipe: a seat spawned before the capture existed refuses to refresh', async () => {
  // An app upgrade leaves live sessions that were created by the OLD build and
  // have no promptRecipe. Rebuilding one from the persistence entry is exactly
  // the second recipe this file exists to forbid, so the only safe answer is to
  // decline and let the next respawn capture one.
  const root = tmp(), name = 'rx';
  const h = mkManager(root);
  try {
    await spawn(h, name);
    const born = bakedBytes(root, name);
    h.m.sessions.get(name).promptRecipe = null;   // the pre-upgrade shape

    assert.strictEqual(h.m.refreshPrompt(name, 'test'), false,
      'no captured recipe must mean no refresh — guessing one is how the divergence gets written into session.md');
    assert.strictEqual(readCache(root, name, 'session'), born, 'and session.md keeps the frozen bytes');
  } finally { h.stop(name); }
});

// --- the refresh actually WORKS when truth moved ---

function plantSnapshot(root, name, block) {
  const row = JSON.stringify({ type: 'attachment', timestamp: '2026-09-21T12:00:00.000Z',
    attachment: { type: 'prompt_snapshot', systemPrompt: ['base', block] } });
  fs.writeFileSync(pathFor(root, name, 'transcript'), `{"type":"user"}\n${row}\n`);
}

test('refresh: a changed team block stages the full gap and advances NEITHER cache file nor the prompt file', async () => {
  const root = tmp(), name = 'rx';
  const h = mkManager(root);
  try {
    await spawn(h, name);
    const born = bakedBytes(root, name);
    plantSnapshot(root, name, born);
    h.m._teamBlockFor = () => ({ teamBlock: 'NEW TEAM BLOCK', teamName: 't', resolvedTeam: null });

    assert.strictEqual(h.m.refreshPrompt(name, 'clear'), true, 'a real change stages a delta');

    assert.strictEqual(bakedBytes(root, name), born, 'the prompt file is NOT rewritten: the CLI does not re-read it at a clear or a compact (measured), so a rewrite only makes our files lie');
    assert.strictEqual(readCache(root, name, 'session'), born, 'session.md stays on what the model runs');
    assert.strictEqual(readCache(root, name, 'notified'), born, 'notified.md is reset to it: the reset destroyed every delta delivered so far');
    const delta = readCache(root, name, 'delta');
    assert.ok(delta && delta.includes('+NEW TEAM BLOCK'), 'and the staged delta carries the new truth for the next prompt');
    assert.ok(readCache(root, name, 'next').includes('NEW TEAM BLOCK'));
  } finally { h.stop(name); }
});

test('compact site: through _fireCompactContinuation, the seat comes out with its frozen prompt intact and the whole snapshot→realIpc gap staged', async () => {
  const root = tmp(), name = 'rx';
  const h = mkManager(root);
  try {
    await spawn(h, name);
    const born = bakedBytes(root, name);
    plantSnapshot(root, name, born);
    h.m._teamBlockFor = () => ({ teamBlock: 'NEW TEAM BLOCK', teamName: 't', resolvedTeam: null });
    const { realIpc } = h.m._realIpcFor(h.m.sessions.get(name).promptRecipe, 'NEW TEAM BLOCK', null);
    const order = [];
    h.m._injectText = () => { order.push('continuation'); };
    const s = h.m.sessions.get(name);
    s._compactContinuation = 'keep going';

    h.m._fireCompactContinuation(s);
    await new Promise((r) => setTimeout(r, 30));

    assert.deepStrictEqual(order, ['continuation'], 'ENTER: the compact handler ran to its continuation');
    assert.strictEqual(readCache(root, name, 'session'), born, 'session.md UNCHANGED');
    assert.strictEqual(bakedBytes(root, name), born, 'append-prompt.md UNCHANGED');
    assert.strictEqual(readCache(root, name, 'delta'), ipcDelta(born, realIpc), 'the staged delta is diff(snapshot, realIpc) — the full gap');
    assert.strictEqual(readCache(root, name, 'next'), realIpc);
  } finally { h.stop(name); }
});

test('compact site: a seat whose files had run ahead of the transcript is re-baselined on the snapshot, not on our bookkeeping', async () => {
  const root = tmp(), name = 'rx';
  const h = mkManager(root);
  try {
    await spawn(h, name);
    const born = bakedBytes(root, name);
    const snapshot = born.replace('[agent:dm TARGET]', '[agent:dm OLDTARGET]');
    assert.notStrictEqual(snapshot, born, 'ENTER: the planted snapshot must differ from what the files claim');
    plantSnapshot(root, name, snapshot);
    const { realIpc } = h.m._realIpcFor(h.m.sessions.get(name).promptRecipe, null, null);
    assert.strictEqual(realIpc, born, 'ENTER: truth has not moved — the only gap is the one our files hid');
    h.m._injectText = () => {};
    const s = h.m.sessions.get(name);

    h.m._fireCompactContinuation(s);

    assert.strictEqual(readCache(root, name, 'session'), snapshot, 'session.md follows the transcript');
    assert.strictEqual(readCache(root, name, 'notified'), snapshot);
    assert.strictEqual(readCache(root, name, 'delta'), ipcDelta(snapshot, born), 'the gap the seat was never told about is staged again');
  } finally { h.stop(name); }
});

// --- MF3: the hook and the refresh no longer race ---

function runSessionStart(root, name, source) {
  const transcript = path.join(root, 'fake-transcript.jsonl');
  fs.writeFileSync(transcript, '');
  const r = require('child_process').spawnSync('/bin/bash', [pathFor(root, name, 'hook')], {
    timeout: 30000, killSignal: 'SIGKILL',
    encoding: 'utf8',
    input: JSON.stringify({ transcript_path: transcript, source }),
  });
  assert.strictEqual(r.status, 0, `SessionStart hook exited ${r.status}: ${r.stderr}`);
}

// The two components observe the same context reset through different channels
// (the CLI's SessionStart hook vs the watcher's session-id / compact-summary
// callbacks) and there is no ordering between them. BOTH orders must leave the
// seat with its frozen prompt untouched AND the full gap staged: the hook's
// reset drops a staged pair only when notified.md had advanced past session.md,
// which is exactly the pair the refresh does not produce.
for (const order of ['hook-first', 'refresh-first']) {
  for (const source of ['clear', 'compact']) {
    test(`MF3: ${order} at a ${source} leaves the frozen prompt alone and the full gap staged`, async () => {
      const root = tmp(), name = 'rx';
      const h = mkManager(root);
      try {
        await spawn(h, name);
        const born = bakedBytes(root, name);
        plantSnapshot(root, name, born);
        h.m._teamBlockFor = () => ({ teamBlock: 'NEW TEAM BLOCK', teamName: 't', resolvedTeam: null });

        if (order === 'hook-first') {
          runSessionStart(root, name, source);
          h.m.refreshPrompt(name, source);
        } else {
          h.m.refreshPrompt(name, source);
          runSessionStart(root, name, source);
        }

        assert.strictEqual(bakedBytes(root, name), born, `${order}: the prompt file is never rewritten under a live CLI`);
        assert.strictEqual(readCache(root, name, 'session'), born,
          `${order}: session.md must equal what the CLI is actually running, or the next spawn stages a delta against bytes nobody has`);
        assert.strictEqual(readCache(root, name, 'notified'), born, `${order}: the baseline is reset to it`);
        const delta = readCache(root, name, 'delta');
        assert.ok(delta && delta.includes('+NEW TEAM BLOCK'),
          `${order}: and the staged delta must survive regardless of who won — a pair the hook drops here is a gap the seat never hears about`);
      } finally { h.stop(name); }
    });
  }
}

const SYSTEM_V1 = 'You are a reviewer.\nRULE one\nRULE two\n';
const SYSTEM_V2 = 'You are a reviewer.\nRULE one\nRULE three\n';

function systemRig() {
  const root = tmp(), name = 'rx';
  const sysFile = path.join(root, 'role.md');
  fs.writeFileSync(sysFile, SYSTEM_V1);
  const h = mkManager(root, { sysFile });
  const leave = () => { h.stop(name); h.m.sessions.delete(name); };
  const resume = async (extraArgs = []) => {
    leave();
    return h.m.create(name, 'claude', os.tmpdir(), extraArgs, 'conv-1', 'ws',
      null, false, null, [], [], [], [], [], null, [], [], null, null);
  };
  return { root, name, sysFile, h, resume };
}

function systemState(root, name) {
  const read = (kind) => readCache(root, name, kind);
  return { system: read('system'), told: read('systemNotified'), next: read('systemNext'), delta: read('delta') };
}

function deliver(root, name) {
  const r = require('child_process').spawnSync('/bin/bash', [pathFor(root, name, 'ipcdeltaScript')], {
    timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0, `drain exited ${r.status}: ${r.stderr}`);
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : null;
}

test('system file: an edit reaches a resumed seat as one staged update, and a resume after its delivery stages none', async () => {
  const { root, name, sysFile, h, resume } = systemRig();
  try {
    await spawn(h, name);
    fs.writeFileSync(sysFile, SYSTEM_V2);
    await resume();

    const staged = readCache(root, name, 'delta');
    assert.ok(staged, 'the resume staged an update');
    assert.ok(staged.startsWith(DELTA_HEADER));
    assert.deepStrictEqual(staged.split('\n').filter((l) => /^[-+]/.test(l)), ['-RULE two', '+RULE three']);
    await resume();
    assert.strictEqual(readCache(root, name, 'delta'), staged, 'a resume before delivery holds the same one update');

    assert.strictEqual(deliver(root, name), staged.trim());
    assert.deepStrictEqual(systemState(root, name), { system: SYSTEM_V1, told: SYSTEM_V2, next: null, delta: null });
    await resume();
    assert.deepStrictEqual(systemState(root, name), { system: SYSTEM_V1, told: SYSTEM_V2, next: null, delta: null });
    assert.strictEqual(deliver(root, name), null);
  } finally { h.stop(name); }
});

test('system file: an edit and a moved team block ride one update, and one delivery advances both records', async () => {
  const { root, name, sysFile, h, resume } = systemRig();
  try {
    await spawn(h, name);
    fs.writeFileSync(sysFile, SYSTEM_V2);
    h.m._teamBlockFor = () => ({ teamBlock: 'NEW TEAM BLOCK', teamName: 't', resolvedTeam: null });
    await resume();

    const told = deliver(root, name);
    assert.ok(told.includes('+RULE three') && told.includes('+NEW TEAM BLOCK'));
    assert.strictEqual(told.split(DELTA_HEADER).length, 2, 'one header');
    assert.ok(readCache(root, name, 'notified').includes('NEW TEAM BLOCK'));
    assert.strictEqual(readCache(root, name, 'systemNotified'), SYSTEM_V2);
    await resume();
    assert.strictEqual(readCache(root, name, 'delta'), null);
  } finally { h.stop(name); }
});

test('system file: an unchanged file stages nothing', async () => {
  const { root, name, h, resume } = systemRig();
  try {
    await spawn(h, name);
    await resume();
    assert.deepStrictEqual(systemState(root, name), { system: SYSTEM_V1, told: SYSTEM_V1, next: null, delta: null });
  } finally { h.stop(name); }
});

test('system file: a seat without a record stages nothing and is recorded from the present file', async () => {
  const { root, name, sysFile, h, resume } = systemRig();
  try {
    await spawn(h, name);
    for (const kind of ['system', 'systemNotified']) fs.unlinkSync(cachePathFor(root, name, kind));
    fs.writeFileSync(sysFile, SYSTEM_V2);
    await resume();
    assert.deepStrictEqual(systemState(root, name), { system: SYSTEM_V2, told: SYSTEM_V2, next: null, delta: null });
  } finally { h.stop(name); }
});

test('system file: a new conversation records the body sent and stages nothing, over an older record', async () => {
  const { root, name, sysFile, h, resume } = systemRig();
  try {
    await spawn(h, name);
    assert.deepStrictEqual(systemState(root, name), { system: SYSTEM_V1, told: SYSTEM_V1, next: null, delta: null });
    fs.writeFileSync(sysFile, SYSTEM_V2);
    await resume();
    assert.ok(readCache(root, name, 'delta'), 'ENTER: an undelivered update is staged');
    h.stop(name);
    h.m.sessions.delete(name);
    await spawn(h, name);
    const { args } = h.spawns[h.spawns.length - 1];
    assert.strictEqual(fs.readFileSync(args[args.indexOf('--system-prompt-file') + 1], 'utf8'), SYSTEM_V2);
    assert.deepStrictEqual(systemState(root, name), { system: SYSTEM_V2, told: SYSTEM_V2, next: null, delta: null });
  } finally { h.stop(name); }
});

test('system file: a missing file on a resume stages nothing and keeps the record', async () => {
  const { root, name, sysFile, h, resume } = systemRig();
  try {
    await spawn(h, name);
    fs.unlinkSync(sysFile);
    await resume();
    assert.deepStrictEqual(systemState(root, name), { system: SYSTEM_V1, told: SYSTEM_V1, next: null, delta: null });
  } finally { h.stop(name); }
});

test('system file: a resume whose own --settings drops the hooks stages nothing and keeps the record', async () => {
  const { root, name, sysFile, h, resume } = systemRig();
  try {
    await spawn(h, name);
    fs.writeFileSync(sysFile, SYSTEM_V2);
    const out = await resume(['--settings', '/tmp/mine.json']);
    assert.deepStrictEqual(systemState(root, name), { system: SYSTEM_V1, told: SYSTEM_V1, next: null, delta: null });
    const warning = out.warnings.find((w) => w.includes('--settings'));
    assert.ok(warning.includes('keeps the system prompt it recorded'), warning);
    assert.ok(!warning.includes('regenerated'), warning);
    await resume();
    assert.ok(readCache(root, name, 'delta').includes('+RULE three'), 'the hooks back, the change is staged');
  } finally { h.stop(name); }
});

test('system file: only a Claude Code seat resumed with its own --settings is warned about the recorded system prompt', async () => {
  for (const [type, warned] of [['claude', 1], ['clodent', 0]]) {
    const { name, h } = systemRig();
    try {
      const create = (resumeId, extraArgs) => h.m.create(name, type, os.tmpdir(), extraArgs, resumeId, 'ws',
        null, false, null, [], [], [], [], [], null, [], [], null, null);
      await create(null, []);
      h.stop(name);
      h.m.sessions.delete(name);
      const out = await create('conv-1', ['--settings', '/tmp/mine.json']);
      assert.strictEqual(h.spawns[1].args[h.spawns[1].args.indexOf('--resume') + 1], 'conv-1', `ENTER: ${type} resumed`);
      const hits = (out.warnings || []).filter((w) => w.includes('keeps the system prompt it recorded'));
      assert.strictEqual(hits.length, warned, type);
    } finally { h.stop(name); }
  }
});

test('system file: the argv of a resumed seat holds no snapshot flag', async () => {
  const { name, h, resume } = systemRig();
  try {
    await spawn(h, name);
    await resume();
    const { args } = h.spawns[1];
    assert.strictEqual(args[args.indexOf('--resume') + 1], 'conv-1', 'ENTER: this is the resumed argv');
    assert.ok(args.includes('--system-prompt-file'), 'ENTER: and it carries the system file');
    assert.deepStrictEqual(args.filter((a) => String(a).includes('--system-prompt-snapshot')), []);
  } finally { h.stop(name); }
});

for (const order of ['hook-first', 'refresh-first']) {
  for (const source of ['clear', 'compact']) {
    test(`system file: ${order} at a ${source} takes the record back to the launch body and stages the change again`, async () => {
      const { root, name, sysFile, h, resume } = systemRig();
      try {
        await spawn(h, name);
        fs.writeFileSync(sysFile, SYSTEM_V2);
        await resume();
        assert.ok(deliver(root, name), 'ENTER: the update was delivered, then lost to the reset');

        if (order === 'hook-first') runSessionStart(root, name, source);
        h.m.refreshPrompt(name, source);
        if (order === 'refresh-first') runSessionStart(root, name, source);

        const st = systemState(root, name);
        assert.deepStrictEqual({ ...st, delta: null }, { system: SYSTEM_V1, told: SYSTEM_V1, next: SYSTEM_V2, delta: null });
        assert.ok(st.delta && st.delta.includes('+RULE three'));
      } finally { h.stop(name); }
    });
  }
}

for (const source of ['clear', 'compact']) {
  test(`system file: the hook alone at a ${source} drops an update staged over a delivered one and resets the record`, async () => {
    const { root, name, sysFile, h, resume } = systemRig();
    try {
      await spawn(h, name);
      fs.writeFileSync(sysFile, SYSTEM_V2);
      await resume();
      assert.ok(deliver(root, name), 'ENTER: the first update was delivered');
      fs.writeFileSync(sysFile, `${SYSTEM_V2}RULE four\n`);
      await resume();
      assert.ok(readCache(root, name, 'delta').includes('+RULE four'), 'ENTER: a second one is staged over it');

      runSessionStart(root, name, source);

      assert.deepStrictEqual(systemState(root, name), { system: SYSTEM_V1, told: SYSTEM_V1, next: null, delta: null });
    } finally { h.stop(name); }
  });
}

// --- clear site: the PRIOR conversation's transcript is the one with rows ---

function plantAccountTranscript(accountDir, cwd, sid, block) {
  const dir = path.join(accountDir, 'projects', claudeProjectSlug(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const row = JSON.stringify({ type: 'attachment', timestamp: '2026-09-21T12:00:00.000Z',
    attachment: { type: 'prompt_snapshot', systemPrompt: ['base', block] } });
  fs.writeFileSync(path.join(dir, `${sid}.jsonl`), `{"type":"user"}\n${row}\n`);
}

test('clear site: through onSessionId, the snapshot is read from the PRIOR conversation\'s transcript in the seat\'s account dir', async () => {
  const root = tmp(), name = 'rx';
  const accountDir = path.join(root, 'account');
  fs.mkdirSync(accountDir, { recursive: true });
  const h = mkManager(root);
  try {
    await spawn(h, name, [], { CLAUDE_CONFIG_DIR: accountDir });
    const born = bakedBytes(root, name);
    const snapshot = born.replace('[agent:dm TARGET]', '[agent:dm OLDTARGET]');
    assert.notStrictEqual(snapshot, born, 'ENTER: the planted snapshot must differ from what the files claim');
    plantAccountTranscript(accountDir, os.tmpdir(), 'conv-1', snapshot);
    assert.ok(!fs.existsSync(pathFor(root, name, 'transcript')), 'ENTER: no symlink — only the account-dir candidate can find the row');
    h.m._injectText = () => {};
    const w = h.watchers.find((x) => x.name === name);
    assert.ok(w && w.onSessionId, 'ENTER: create() handed the watcher a session-id callback');

    w.onSessionId('conv-1');
    assert.strictEqual(readCache(root, name, 'delta'), null, 'ENTER: the first id is an adopt, not a clear');
    w.onSessionId('conv-2');

    assert.strictEqual(h.m.sessions.get(name).sessionId, 'conv-2');
    assert.strictEqual(readCache(root, name, 'session'), snapshot, 'session.md follows the prior conversation\'s snapshot');
    assert.strictEqual(readCache(root, name, 'delta'), ipcDelta(snapshot, born), 'the gap the seat was never told about is staged for the fresh conversation');
    assert.strictEqual(bakedBytes(root, name), born, 'append-prompt.md UNCHANGED');
  } finally { h.stop(name); }
});

test('clear site: a --fork-session seat\'s first id edge does not adopt the PARENT\'s snapshot', async () => {
  const root = tmp(), name = 'rx';
  const accountDir = path.join(root, 'account');
  fs.mkdirSync(accountDir, { recursive: true });
  const h = mkManager(root);
  try {
    await h.m.create(name, 'claude', os.tmpdir(), [], 'parent-1', 'ws',
      null, true, null, [], [], [], [], [], null, [], [], null, { CLAUDE_CONFIG_DIR: accountDir }, true);
    const s = h.m.sessions.get(name);
    assert.strictEqual(s.sessionId, 'parent-1', 'ENTER: a fork starts under the parent\'s id');
    assert.strictEqual(s.forked, true);
    const born = bakedBytes(root, name);
    const parentBlock = born.replace('[agent:dm TARGET]', '[agent:dm PARENTTARGET]');
    plantAccountTranscript(accountDir, os.tmpdir(), 'parent-1', parentBlock);
    h.m._injectText = () => {};
    const w = h.watchers.find((x) => x.name === name);

    w.onSessionId('child-1');

    assert.strictEqual(readCache(root, name, 'session'), born, 'the fresh bake stands: the parent\'s block is not what this seat runs');
    assert.strictEqual(readCache(root, name, 'delta'), null);
    assert.strictEqual(s.forked, false, 'and the gate is one-shot: a later /clear is an ordinary one');
  } finally { h.stop(name); }
});
