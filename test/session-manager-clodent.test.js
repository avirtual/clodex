'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const osReal = require('node:os');
const pathReal = require('node:path');

const { intentEnabled } = require('../intent-catalog');
const { createSessionManager, clodentVersionAtLeast, clodentVersionOk } = require('../session-manager');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { processStubs } = require('./lib/process-stubs');
const { pathFor: pathForReal, runDirFor: runDirForReal } = require('../clodex-paths');
const { mergeClaudeSystemPrompt, mergeInstructionBodies } = require('../argv-merge');
const { classifyNotification } = require('../attention');
const { createCliHooks } = require('../cli-hooks');
const { createSkillDelivery, CATALOG_INTRO } = require('../skill-delivery');
const { confine } = require('../path-confine');
const { buildSkillPlugin, skillMd, parseSkillFrontmatter } = require('../skills-util');

const RESUME = '6a1f0c2e-1111-4222-8333-944455556666';
const WIRE_BASE = 'http://127.0.0.1:9/wire';

function mkClodent({ proxyBase = 'http://127.0.0.1:7811', sysFile = null, entries = {}, probeClodentVersion = () => 'clodent 0.5.2\n', wire = false, library = null, streamSeat = null, clodentToolList = null } = {}) {
  const root = mkTmpRoot('clodex-clodent-');
  const home = pathReal.join(root, 'home');
  fsReal.mkdirSync(home, { recursive: true });
  const cwd = pathReal.join(root, 'proj.x');
  fsReal.mkdirSync(cwd, { recursive: true });
  const spawns = [];
  const removals = [];
  const hooks = [];
  const watchers = [];
  const probes = [];
  const registers = [];
  const hints = [];
  const skillCalls = [];
  const mcpWrites = [];
  const cleanups = [];
  const skillPluginsDir = pathReal.join(root, 'skill-plugins');
  const realDelivery = library ? createSkillDelivery({
    fs: fsReal, path: pathReal, confine, ensureDir: (d) => fsReal.mkdirSync(d, { recursive: true }), SKILL_PLUGINS_DIR: skillPluginsDir,
    SKILL_PLUGIN_NAME: 'clodex-skills', buildSkillPlugin, skillMd, parseSkillFrontmatter,
  }) : null;
  const SessionManager = createSessionManager({
    killPid: processStubs().killPid,
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    MSG_DIR: pathReal.join(root, 'messages'),
    PENDING_DIR: pathReal.join(root, 'pending'),
    fs: fsReal, path: pathReal, os: { ...osReal, homedir: () => home },
    pathFor: pathForReal, runDirFor: runDirForReal,
    ensureDir: (d) => fsReal.mkdirSync(d, { recursive: true }),
    setupClaudeHook: (...a) => { hooks.push(a); return pathForReal(root, a[0], 'settings'); },
    bakePrompt: (_r, _n, realIpc, freeze, opts) => `${realIpc}|freeze=${freeze}|snapshot=${opts.snapshot}`,
    promptCacheDir: () => pathReal.join(root, 'cache'),
    readCache: () => null,
    buildIpcPrompt: () => 'IPC',
    mergeClaudeSystemPrompt,
    mergeCodexInstructions: (a) => ({ cleaned: [...a], merged: '' }),
    mergeInstructionBodies,
    readAppendBodies: () => [],
    resolveSystemPromptFile: () => sysFile,
    pluginGrammarLines: () => [], intentEnabled,
    resolveTeam: () => null,
    formatTeamBlock: () => '',
    matchSeatRole: () => null,
    getAgentLibrary: () => ({ list: () => [] }),
    unionEnabled: () => [],
    writeAgentPlugin: (name) => pathReal.join(root, 'agent-plugins', name),
    effectiveInjectedAgents: () => [],
    deliverSkills: (provider, name, records) => { skillCalls.push([provider, name, records.length]); return realDelivery ? realDelivery.deliver(provider, name, records) : null; },
    skillDeliveryProviders: () => (realDelivery ? realDelivery.providers() : ['claude', 'codex', 'muse']),
    getPluginBundles: () => [{ id: 'bundle-a', shipped: true, skills: library ? library.bundleSkills : [], agents: [] }],
    writeBundlePlugins: (name, bundles) => bundles.map((b) => ({ dir: pathReal.join(root, 'bundles', name, b.id), skills: [], agents: [] })),
    cleanupSkills: (provider, name) => { cleanups.push(['skills', provider, name]); }, cleanupClaudeHook: (name) => { cleanups.push(['hook', name]); }, cleanupCodexHook: () => {}, cleanupAgentPlugin: (name) => { cleanups.push(['agents', name]); }, cleanupMuseSeat: () => {},
    writeMcpConfig: (name) => { mcpWrites.push(['config', name]); },
    writeMcpCatalog: (name, catalog) => {
      mcpWrites.push(['catalog', name]);
      const file = pathForReal(root, name, 'mcpCatalog');
      fsReal.mkdirSync(pathReal.dirname(file), { recursive: true });
      fsReal.writeFileSync(file, JSON.stringify(catalog));
      return { changed: true };
    },
    crypto: require('node:crypto'),
    effectiveInjectedSkills: () => (library ? library.skills : []),
    probeClodentVersion, clodentToolList,
    stripLevelOf: () => 0,
    getPersistence: () => ({ list: () => [], get: (n) => entries[n] || null, upsert: () => {}, setSessionId: () => {}, remove: (n) => { removals.push(n); } }),
    getUiSettings: () => ({ get: () => ({}) }),
    getEnvScopes: () => ({ all: () => ({ global: {}, workspaces: {} }) }),
    getUserDataPath: () => root,
    getRemoteServer: () => null,
    getPromptLibrary: () => ({ raw: () => null }),
    memoryStore: { list: () => [] },
    composeDigest: () => null,
    resolveProxyBase: () => proxyBase,
    resolveProxyAgentId: ({ name }) => `clodex-${name}-rt`,
    normalizeProxyBase: (v) => v,
    lastTranscriptWrite: () => null,
    ProxyClient: {
      spawnerHint: (...a) => { hints.push(a); return Promise.resolve({ status: 200 }); },
      probe: (...a) => { probes.push(a); return Promise.resolve({ capabilities: { accounts: true } }); },
      registerAccount: (...a) => { registers.push(a); return Promise.resolve({ status: 200 }); },
    },
    childProcess: { execFile: (cmd, args, opts, cb) => cb(null, '', '') },
    registry: { register: () => {}, unregister: () => {} },
    Transport: class {
      static async isSocketLive() { return false; }
      async start() {}
      stop() {}
    },
    JsonlWatcher: class {
      constructor(name, onText, onSessionId, onActivity, onCompact, onTouches, opts) { watchers.push({ name, onActivity, opts }); }
      start() {}
      stop() {}
    },
    pty: {
      spawn: (cmd, args, opts) => {
        spawns.push({ cmd, args, opts });
        let exit = null;
        return { onData() {}, onExit(fn) { exit = fn; }, pid: 999, kill() { if (exit) exit({ exitCode: 0, signal: null }); } };
      },
    },
    parkDelivery: require('../pending-store').parkDelivery,
    drainPending: require('../pending-store').drainPending,
    countPending: require('../pending-store').countPending,
    hasActivePending: require('../pending-store').hasActivePending,
    spawnStreamSeat: (o) => {
      spawns.push({ cmd: o.cmd, args: o.args, opts: { env: o.env } });
      const seat = { pid: 998, startedAt: 1, startTime: 1, stderrTail: '', send: () => Promise.resolve(), close() {}, kill() {} };
      return streamSeat ? streamSeat(o, seat, spawns.length) : seat;
    },
    notifyOS: () => {},
    collectSystemDiagnostics: () => ({}),
    whichBin: () => null,
    diagWarning: () => '',
    diagSummary: () => '',
    log: { info() {}, warn() {}, error() {}, debug() {} },
    DEFAULT_WORKSPACE_ID: 'default',
    WIRE_SHADOW: wire, WIRE_INTENTS_LIVE: wire,
  });
  const m = new SessionManager();
  m._sendToSession = () => {};
  const broadcasts = [];
  m._broadcast = (ch, msg) => broadcasts.push([ch, msg]);
  const stop = (name) => {
    const s = m.sessions.get(name);
    if (!s) return;
    try { if (s.watcher) s.watcher.stop(); } catch {}
    try { if (s.ctxWatcher) s.ctxWatcher.close(); } catch {}
    try { if (s.intentSocket) s.intentSocket.stop(); } catch {}
    clearTimeout(s._bootDrainTimer);
    clearTimeout(s._bootSettleTimer);
    clearTimeout(s._bootNudgeTimer);
    clearTimeout(s._replayFallbackTimer);
    try { if (s.sentinel) s.sentinel.stop(); } catch {}
    s._dead = true;
    for (const k of ['_injectHoldTimer', '_parkCapTimer', '_parkedDrainFallbackTimer', '_reviewStartTimer', '_streamInitTimer', '_streamHoldTimer', '_resultHold']) clearTimeout(s[k]);
    m.sessions.delete(name);
  };
  const create = (name, { type = 'clodent', extraArgs = [], resumeId = null, fork = false, sessionEnv = { ANTHROPIC_API_KEY: 'sk-test' }, effort = null, denyBuiltins = [], disabledTools = [], disabledSkills = [], shellDeny = null, protectCredentials = null, noWire = false, io = 'pty' } = {}) => m.create(
    name, type, cwd, extraArgs, resumeId, 'ws', null, fork, null,
    [], denyBuiltins, disabledTools, disabledSkills, [], null, [], [], null, sessionEnv,
    false, noWire, null, shellDeny, null, io, effort, protectCredentials,
  );
  const wireRegs = [];
  if (wire) {
    m._ensureWire = async () => ({
      registerAgent: (agent, opts) => { wireRegs.push({ agent, upstreams: opts.upstreams, spill: opts.spill }); return WIRE_BASE; },
    });
  }
  const settings = (name) => pathForReal(root, name, 'settings');
  const prompt = (name) => pathForReal(root, name, 'appendPrompt');
  const link = (name) => pathForReal(root, name, 'transcript');
  const agentDir = (name) => pathReal.join(root, 'agent-plugins', name);
  const bundleDir = (name) => pathReal.join(root, 'bundles', name, 'bundle-a');
  return { m, root, home, cwd, skillPluginsDir, spawns, removals, hooks, watchers, probes, registers, hints, broadcasts, skillCalls, mcpWrites, cleanups, create, stop, settings, prompt, link, agentDir, bundleDir, wireRegs };
}

function noMcpFlags(args) {
  for (const flag of ['--mcp-config', '--strict-mcp-config', '-p']) {
    assert.ok(!args.includes(flag), `a clodent argv carries no ${flag}`);
  }
}

async function claudeAndClodent(f, opts) {
  await f.create('seat', { ...opts, type: 'claude' });
  const claudeSessionId = f.m.sessions.get('seat').sessionId;
  f.stop('seat');
  await f.create('seat', { ...opts, type: 'clodent' });
  const clodentSessionId = f.m.sessions.get('seat').sessionId;
  f.stop('seat');
  assert.strictEqual(f.spawns.length, 2, 'ENTER: one claude and one clodent PTY spawn');
  assert.strictEqual(f.hooks.length, 2, 'ENTER: both arms wrote Clodex hook settings');
  return { claude: f.spawns[0], clodent: f.spawns[1], hooks: f.hooks, sessionIds: [claudeSessionId, clodentSessionId] };
}

function withoutMcp(args, mcpPath) {
  return withoutFlag(withoutMcpFlags(args, mcpPath), '--plugin-dir');
}

function withoutFlag(args, flag) {
  return args.filter((a, i) => a !== flag && args[i - 1] !== flag);
}

function withoutMcpFlags(args, mcpPath) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--strict-mcp-config') continue;
    if (args[i] === '--mcp-config' && args[i + 1] === mcpPath) { i += 1; continue; }
    out.push(args[i]);
  }
  return out;
}

test('clodent: a fresh seat spawns `clodent` with Clodex hooks, the messages add-dir and the baked prompt, and no plugin dir — whole argv and env', async () => {
  const f = mkClodent();
  const runnerBaseUrl = process.env.ANTHROPIC_BASE_URL;
  delete process.env.ANTHROPIC_BASE_URL;
  try {
    await f.create('seat', { extraArgs: ['--model', 'claude-haiku-5-5'] });
  } finally {
    if (runnerBaseUrl !== undefined) process.env.ANTHROPIC_BASE_URL = runnerBaseUrl;
  }
  try {
    assert.strictEqual(f.spawns.length, 1, 'ENTER: one PTY spawn');
    const { cmd, args, opts } = f.spawns[0];
    assert.strictEqual(cmd, 'clodent');
    assert.deepStrictEqual(args, [
      '--model', 'claude-haiku-5-5',
      '--settings', f.settings('seat'),
      '--add-dir', pathReal.join(f.root, 'messages'),
      '--append-system-prompt-file', f.prompt('seat'),
    ]);
    noMcpFlags(args);
    assert.deepStrictEqual(f.mcpWrites, [], 'no MCP config and no MCP catalog for a clodent seat');
    assert.strictEqual(fsReal.readFileSync(f.prompt('seat'), 'utf-8'), 'IPC|freeze=false|snapshot=null');
    assert.strictEqual(fsReal.statSync(f.prompt('seat')).mode & 0o777, 0o600);
    assert.strictEqual(f.hooks.length, 1);
    const [hookName, hookProxy, , , , , hookWire, , , hookStream, hookEffort] = f.hooks[0];
    assert.deepStrictEqual([hookName, hookProxy, hookWire, hookStream, hookEffort], ['seat', 'http://127.0.0.1:7811', null, false, null],
      'with the wire off in this fixture the hook settings route through the external proxy, with no effort');
    assert.strictEqual(opts.cwd, f.cwd);
    assert.strictEqual(opts.env.TERM, 'xterm-256color');
    assert.strictEqual(opts.env.CLODEX_HOME, f.root);
    assert.strictEqual(opts.env.FORCE_HYPERLINK, '1');
    assert.strictEqual(opts.env.ANTHROPIC_API_KEY, 'sk-test', 'a seat env key passes through');
    assert.strictEqual(opts.env.ANTHROPIC_BASE_URL, undefined, 'the base URL rides the settings file, not the PTY env');
    assert.strictEqual(opts.env.CLODEX_SEAT, 'seat', 'the seat gets the intent channel its hooks reach');
    assert.ok(opts.env.CLODEX_INTENT_SOCK && opts.env.CLODEX_INTENT_CRED);
    assert.strictEqual(opts.env.WB_WRAP_NAME, undefined);
    assert.deepStrictEqual([f.probes.length, f.registers.length, f.hints.length], [0, 0, 0], 'no account dir and no hint env, so no probe, account register or spawner hint');
    const s = f.m.sessions.get('seat');
    assert.strictEqual(s.agentType, 'clodent');
    assert.strictEqual(s.sessionId, null, 'the SessionStart hook reports the id, as for Claude');
    assert.strictEqual(s.proxyBase, 'http://127.0.0.1:7811');
    assert.strictEqual(s.wireRouted, false);
    assert.strictEqual(s.selectionDrain, true);
    assert.deepStrictEqual(f.watchers.map((w) => [w.name, w.opts.reader.id]), [['seat', 'claude']]);
  } finally { f.stop('seat'); }
});

test('clodent: the argv is the claude PTY argv apart from cmd and the MCP flags, fresh, resumed and forked, with denies and a credential sandbox', async () => {
  for (const opts of [
    { extraArgs: ['--model', 'claude-haiku-5-5'] },
    { resumeId: RESUME, extraArgs: ['--dangerously-skip-permissions'] },
    { resumeId: RESUME, fork: true },
    { protectCredentials: ['~/.ssh'], disabledTools: ['WebFetch'], shellDeny: ['Bash(rm:*)'], denyBuiltins: ['Explore'] },
  ]) {
    const f = mkClodent();
    const { claude, clodent, hooks, sessionIds } = await claudeAndClodent(f, opts);
    const label = JSON.stringify(opts);
    assert.deepStrictEqual([claude.cmd, clodent.cmd], ['claude', 'clodent'], label);
    const mcpPath = pathForReal(f.root, 'seat', 'mcpConfig');
    assert.ok(claude.args.includes('--mcp-config') && claude.args.includes('--strict-mcp-config'), `ENTER: the claude argv carries its MCP flags ${label}`);
    assert.deepStrictEqual(clodent.args, withoutMcp(claude.args, mcpPath), label);
    const sansClock = (h) => h.filter((_, i) => i !== 7 && i !== 16 && i !== 19);
    assert.deepStrictEqual([hooks[0][16], hooks[1][16]], [null, '1h'], `only the standing clodent seat asks for the one-hour cache ${label}`);
    assert.deepStrictEqual([hooks[0][1], hooks[1][1]], ['http://127.0.0.1:7811', 'http://127.0.0.1:7811'], `both seats route through the proxy ${label}`);
    assert.deepStrictEqual(sansClock(hooks[1]), sansClock(hooks[0]), `the settings file is written from the same setupClaudeHook arguments ${label}`);
    assert.deepStrictEqual(sessionIds[1], sessionIds[0], label);
    assert.deepStrictEqual(clodent.opts.env.CLODEX_SEAT, claude.opts.env.CLODEX_SEAT);
  }
});

test('clodent: protectCredentials and every deny reach the settings file; the seat spawns with no warning', async () => {
  const f = mkClodent();
  const res = await f.create('seat', { protectCredentials: ['~/.ssh'], disabledTools: ['WebFetch'], shellDeny: ['Bash(rm:*)'], denyBuiltins: ['Explore'] });
  try {
    assert.strictEqual(f.spawns.length, 1, 'spawned, not refused');
    assert.strictEqual(res.warnings, undefined);
    assert.deepStrictEqual(f.broadcasts.filter(([ch, msg]) => ch === 'ipc-message' && msg.type === 'system'), []);
    const [, , , denyBuiltins, disabledTools, , , , shellDeny, , , protectCredentials] = f.hooks[0];
    assert.deepStrictEqual([denyBuiltins, disabledTools, shellDeny, protectCredentials], [['Explore'], ['WebFetch'], ['Bash(rm:*)'], ['~/.ssh']]);
  } finally { f.stop('seat'); }
});

test('clodent: CLODENT_HOME in the seat env reaches the PTY env and is the account dir', async () => {
  const f = mkClodent();
  const clodentHome = pathReal.join(f.root, 'clodent-home');
  fsReal.mkdirSync(clodentHome);
  await f.create('seat', { sessionEnv: { CLODENT_HOME: clodentHome } });
  try {
    const { opts } = f.spawns[0];
    assert.strictEqual(opts.env.CLODENT_HOME, clodentHome);
    assert.strictEqual(opts.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_API_KEY, 'Clodex adds no key of its own');
    assert.strictEqual(f.m.sessions.get('seat').accountDir, clodentHome);
    assert.strictEqual(f.hooks[0][15], clodentHome, 'the seat CLODENT_HOME reaches setupClaudeHook, which sandboxes it');
  } finally { f.stop('seat'); }
});

test('clodent: the kill cleanup removes the hook settings, the agent plugin and the claude skill and bundle plugin dir it wrote', async () => {
  const f = mkClodent();
  await f.create('seat');
  assert.strictEqual(f.spawns.length, 1, 'ENTER: spawned');
  f.m._cleanup('seat');
  assert.deepStrictEqual(f.cleanups, [['agents', 'seat'], ['hook', 'seat'], ['agents', 'seat'], ['skills', 'claude', 'seat']], 'the spawn clears any stale agent plugin; the kill clears the hook, the agent plugin and the skill dir');
  assert.strictEqual(f.m.sessions.has('seat'), false);
});

test('clodent: _claudeTranscriptPath resolves the home by adapter envKey — accountDir, else ~/.clodent for clodent and ~/.claude for claude', () => {
  const f = mkClodent();
  assert.strictEqual(f.m._claudeTranscriptPath('/a/b.c', '/acct', 'S', 'clodent'), '/acct/projects/-a-b-c/S.jsonl');
  assert.strictEqual(f.m._claudeTranscriptPath('/a/b.c', null, 'S', 'clodent'), pathReal.join(f.home, '.clodent', 'projects', '-a-b-c', 'S.jsonl'));
  assert.strictEqual(f.m._claudeTranscriptPath('/a/b.c', null, 'S'), pathReal.join(f.home, '.claude', 'projects', '-a-b-c', 'S.jsonl'));
});

test('clodent: a resume passes --resume <id>, a fork adds --fork-session, neither mints --session-id', async () => {
  const f = mkClodent();
  await f.create('r', { resumeId: RESUME });
  await f.create('k', { resumeId: RESUME, fork: true });
  try {
    const [r, k] = f.spawns.map((s) => s.args);
    assert.deepStrictEqual(r, [
      '--settings', f.settings('r'),
      '--add-dir', pathReal.join(f.root, 'messages'),
      '--resume', RESUME,
      '--append-system-prompt-file', f.prompt('r'),
    ]);
    assert.deepStrictEqual(k.slice(k.indexOf('--resume')), ['--resume', RESUME, '--fork-session', '--append-system-prompt-file', f.prompt('k')]);
    assert.ok(!r.includes('--session-id') && !k.includes('--session-id'));
    assert.strictEqual(f.m.sessions.get('r').sessionId, RESUME);
    assert.strictEqual(f.m.sessions.get('k').forked, true);
    assert.strictEqual(fsReal.readFileSync(f.prompt('r'), 'utf-8'), 'IPC|freeze=false|snapshot=null', 'a clodent resume rebakes, never freezes');
  } finally { f.stop('r'); f.stop('k'); }
});

test('clodent: postures ride the extra args — --permission-mode plan is the read-only cap, --dangerously-skip-permissions and --yolo are bypass', async () => {
  const { ADAPTERS, postureOf } = require('../cli-adapters');
  const f = mkClodent({ sysFile: '/lib/system.md' });
  await f.create('ro', { extraArgs: ['--permission-mode', 'plan'] });
  await f.create('skip', { extraArgs: ['--dangerously-skip-permissions'] });
  await f.create('yolo', { extraArgs: ['--yolo'] });
  try {
    const [ro, skip, yolo] = f.spawns.map((s) => s.args);
    assert.deepStrictEqual(ro.slice(0, 2), ['--permission-mode', 'plan']);
    assert.deepStrictEqual(ro.slice(-4), ['--system-prompt-file', '/lib/system.md', '--append-system-prompt-file', f.prompt('ro')]);
    assert.strictEqual(skip[0], '--dangerously-skip-permissions');
    assert.strictEqual(yolo[0], '--yolo');
    assert.deepStrictEqual([ro, skip, yolo].map((a) => postureOf(ADAPTERS.clodent, a)), ['read-only', 'bypass', 'bypass']);
  } finally { f.stop('ro'); f.stop('skip'); f.stop('yolo'); }
});

test('clodent: effort xhigh becomes --effort xhigh before the append prompt, not a settings effort', async () => {
  const f = mkClodent();
  const res = await f.create('seat', { effort: 'xhigh' });
  try {
    const { args } = f.spawns[0];
    assert.deepStrictEqual(args.slice(-4), ['--effort', 'xhigh', '--append-system-prompt-file', f.prompt('seat')]);
    assert.strictEqual(f.hooks[0][10], null, 'no effortLevel in the settings file');
    assert.strictEqual(res.warnings, undefined);
  } finally { f.stop('seat'); }
});

test('clodent: an effort the CLI does not take is a warning and no --effort', async () => {
  const f = mkClodent();
  const res = await f.create('seat', { effort: 'ultra' });
  try {
    assert.ok(!f.spawns[0].args.includes('--effort'));
    assert.deepStrictEqual(res.warnings, ['effort "ultra" is not one of low, medium, high, xhigh, max (clodent), or default; spawned at the CLI\'s default effort.']);
  } finally { f.stop('seat'); }
});

test('clodent: an own --settings in the extra args installs no Clodex hook', async () => {
  const f = mkClodent();
  await f.create('seat', { extraArgs: ['--settings', '/mine.json'] });
  try {
    assert.strictEqual(f.hooks.length, 0);
    assert.strictEqual(f.spawns[0].args.filter((a) => a === '--settings').length, 1);
    assert.strictEqual(f.m.sessions.get('seat').selectionDrain, false);
  } finally { f.stop('seat'); }
});

test('clodent: the 0.3.0 Notification shape {notification_type:"permission_prompt"} classifies as a permission dialog', () => {
  assert.strictEqual(classifyNotification({ notification_type: 'permission_prompt', tool: 'Bash', id: 'toolu_1', message: 'rm -rf build' }), 'permission');
  assert.strictEqual(classifyNotification({ notification_type: 'permission', message: 'rm -rf build' }), 'other');
  assert.strictEqual(classifyNotification({ notification_type: 'idle', message: 'rm -rf build' }), 'other');
});

test('clodent: a resume seeds activityTs from the resumed transcript mtime, not now', async () => {
  const f = mkClodent();
  const p = pathReal.join(f.home, '.clodent', 'projects', f.cwd.replace(/[/.]/g, '-'), `${RESUME}.jsonl`);
  fsReal.mkdirSync(pathReal.dirname(p), { recursive: true });
  fsReal.writeFileSync(p, '{}\n');
  const old = new Date(Math.floor(Date.now() / 1000) * 1000 - 86400 * 1000);
  fsReal.utimesSync(p, old, old);
  await f.create('seat', { resumeId: RESUME });
  try { assert.strictEqual(f.m.sessions.get('seat').activityTs, old.getTime()); } finally { f.stop('seat'); }
});

test('clodent: a ticket-loop seat (ephemeral record) asks for no cache TTL, a standing one for 1h, a claude seat for none', async () => {
  const f = mkClodent({ entries: { hand: { name: 'hand', ephemeral: true }, lead: { name: 'lead' } } });
  await f.create('hand');
  f.stop('hand');
  await f.create('lead');
  f.stop('lead');
  await f.create('cl', { type: 'claude' });
  f.stop('cl');
  assert.deepStrictEqual(f.hooks.map((h) => [h[0], h[16]]), [['hand', null], ['lead', '1h'], ['cl', null]]);
});

test('clodent: below 0.5.2 or off PATH the seat refuses to spawn, naming what it found; a passing probe runs once per manager', async () => {
  for (const [out, found] of [['clodent 0.5.1\n', 'found 0.5.1'], [null, 'not on PATH']]) {
    const f = mkClodent({ probeClodentVersion: () => { if (out == null) throw Object.assign(new Error('spawn clodent ENOENT'), { code: 'ENOENT' }); return out; } });
    try {
      await assert.rejects(f.create('seat'), { message: `clodent 0.5.2 or newer is required (${found}): install or upgrade with \`npm i -g clodent\`` });
      assert.deepStrictEqual([f.spawns.length, f.hooks.length], [0, 0]);
    } finally { f.stop('seat'); }
  }
  let calls = 0;
  const f = mkClodent({ probeClodentVersion: () => { calls++; return 'clodent 0.10.0\n'; } });
  await f.create('a');
  f.stop('a');
  await f.create('b');
  f.stop('b');
  await f.create('c', { type: 'claude' });
  f.stop('c');
  assert.deepStrictEqual([calls, f.spawns.length], [1, 3]);
});

test('clodent 0.6.0+: the seat gets the same mcp-tools.json as a Claude seat with identical grants, and no mcp.json', async () => {
  const entries = {};
  const f = mkClodent({ entries, probeClodentVersion: () => 'clodent 0.6.0\n' });
  try {
    await f.create('cd');
    await f.create('cl', { type: 'claude', sessionEnv: { ANTHROPIC_API_KEY: 'sk-test' } });
    const read = (n) => JSON.parse(fsReal.readFileSync(pathForReal(f.root, n, 'mcpCatalog'), 'utf-8'));
    const cd = read('cd');
    assert.ok(cd.tools.some((t) => t.name === 'dm'), 'ENTER: the clodent catalog carries the dm tool');
    assert.deepStrictEqual(cd, read('cl'));
    assert.ok(!fsReal.existsSync(pathForReal(f.root, 'cd', 'mcpConfig')), 'no mcp.json for a clodent seat');
    entries.cd = { name: 'cd', type: 'clodent' };
    assert.deepStrictEqual(f.m.refreshSeatCatalog('cd'), { changed: true });
  } finally { f.stop('cd'); f.stop('cl'); }
});

test('clodent below 0.6.0: no catalog at spawn, a stale one is unlinked, refreshSeatCatalog is null', async () => {
  const entries = { cd: { name: 'cd', type: 'clodent' } };
  const f = mkClodent({ entries, probeClodentVersion: () => 'clodent 0.5.2\n' });
  const file = pathForReal(f.root, 'cd', 'mcpCatalog');
  fsReal.mkdirSync(pathReal.dirname(file), { recursive: true });
  fsReal.writeFileSync(file, '{"stale":true}');
  try {
    await f.create('cd');
    assert.strictEqual(f.spawns.length, 1, 'ENTER: the seat spawned');
    assert.ok(!fsReal.existsSync(file), 'the stale catalog is gone');
    assert.deepStrictEqual(f.mcpWrites, []);
    assert.strictEqual(f.m.refreshSeatCatalog('cd'), null);
  } finally { f.stop('cd'); }
});

test('refreshSeatCatalog: codex and muse seats stay null on a clodent-0.6.0 manager', async () => {
  const entries = {};
  const f = mkClodent({ entries, probeClodentVersion: () => 'clodent 0.6.0\n' });
  try {
    await f.create('cd');
    for (const type of ['codex', 'muse']) {
      f.m.sessions.set(type, { name: type, type });
      entries[type] = { name: type, type };
      assert.strictEqual(f.m.refreshSeatCatalog(type), null, type);
    }
    entries.cd = { name: 'cd', type: 'clodent' };
    assert.notStrictEqual(f.m.refreshSeatCatalog('cd'), null, 'ENTER: the clodent seat on the same manager refreshes');
  } finally { f.stop('cd'); f.m.sessions.delete('codex'); f.m.sessions.delete('muse'); }
});

test('clodentVersionAtLeast: compares numerically against the given floor', () => {
  for (const [out, ok] of [['clodent 0.6.0\n', true], ['0.5.9', false], ['0.10.0', true], ['1.0.0', true], ['0.5.2', false], ['garbage', false]]) {
    assert.strictEqual(clodentVersionAtLeast(out, 0, 6, 0), ok, JSON.stringify(out));
  }
});

test('clodentVersionOk: 0.5.2 is the floor, compared numerically; garbage fails', () => {
  for (const [out, ok] of [['0.5.1', false], ['0.5.2', true], ['0.10.0', true], ['clodent 0.5.2\n', true], ['clodent 0.4.9', false], ['1.0.0', true], ['garbage', false], ['', false], [null, false], ['clodent v0.6', false]]) {
    assert.strictEqual(clodentVersionOk(out), ok, JSON.stringify(out));
  }
});

test('clodent: a stream repoint with no transcript link yet points under the clodent home, not ~/.claude', () => {
  const f = mkClodent();
  fsReal.mkdirSync(runDirForReal(f.root, 'rp'), { recursive: true });
  f.m._repointStreamTranscript({ io: 'stream', cwd: f.cwd, type: 'clodent', accountDir: null, name: 'rp' }, RESUME);
  assert.strictEqual(fsReal.readlinkSync(f.link('rp')), pathReal.join(f.home, '.clodent', 'projects', f.cwd.replace(/[/.]/g, '-'), `${RESUME}.jsonl`));
});

test('clodent: with the wire on, the seat registers with the wire chained to the external proxy and its settings env points at the wire base', async () => {
  const f = mkClodent({ wire: true });
  try {
    await f.create('seat');
    assert.deepStrictEqual(f.wireRegs, [
      { agent: 'seat', upstreams: { anthropic: 'http://127.0.0.1:7811/agent/clodex-seat-rt/anthropic' }, spill: null },
    ]);
    assert.strictEqual(f.hooks.length, 1, 'ENTER: one hook settings write');
    assert.strictEqual(f.hooks[0][6], WIRE_BASE, 'setupClaudeHook gets the wire base');
    const s = f.m.sessions.get('seat');
    assert.deepStrictEqual([s.proxyBase, s.proxyAgent, s.wireRouted], ['http://127.0.0.1:7811', 'clodex-seat-rt', true]);
    const hookRoot = mkTmpRoot('clodex-clodent-hooks-');
    const realHooks = createCliHooks({
      REGISTRY_DIR: hookRoot,
      memoryStore: { list: () => [] },
      getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
      nodeInterp: process.execPath,
    });
    const written = JSON.parse(fsReal.readFileSync(realHooks.setupClaudeHook(...f.hooks[0]), 'utf-8'));
    assert.deepStrictEqual(written.env, { ANTHROPIC_BASE_URL: `${WIRE_BASE}/anthropic`, CLAUDE_CODE_GATEWAY_HINT_HEADERS: '1' });
  } finally { f.stop('seat'); }
});

test('clodent: noWire skips the wire registration and nulls the proxy, so no base URL reaches the settings', async () => {
  const f = mkClodent({ wire: true });
  try {
    await f.create('seat', { noWire: true });
    assert.deepStrictEqual(f.wireRegs, []);
    assert.strictEqual(f.hooks.length, 1, 'ENTER: one hook settings write');
    assert.deepStrictEqual([f.hooks[0][1], f.hooks[0][6]], [null, null]);
    const s = f.m.sessions.get('seat');
    assert.deepStrictEqual([s.proxyBase, s.wireRouted, s.noWire], [null, false, true]);
  } finally { f.stop('seat'); }
});

test('clodent: a wire-routed clodent seat keeps the transcript watcher as its intent source while a claude seat flips to the wire', async () => {
  const f = mkClodent({ wire: true });
  const sources = [];
  for (const type of ['claude', 'clodent']) {
    await f.create('seat', { type });
    const s = f.m.sessions.get('seat');
    sources.push([type, s.wireRouted, s.intentSource]);
    f.stop('seat');
  }
  assert.deepStrictEqual(sources, [['claude', true, 'wire'], ['clodent', true, 'jsonl']]);
});

test('clodent: a wire-routed clodent seat gets the main-thread check from the wire like claude and codex (clodent has no subagents, so every wire request is main)', async () => {
  const f = mkClodent({ wire: true });
  const asked = [];
  f.m._wire = { consumeMainToolUse: (agent, id) => { asked.push([agent, id]); return true; } };
  const rows = [];
  for (const type of ['claude', 'clodent']) {
    await f.create('seat', { type });
    const s = f.m.sessions.get('seat');
    const check = f.m._consumeMainToolUseFor(s);
    rows.push([type, s.wireRouted, check ? check('toolu_1') : null]);
    f.stop('seat');
  }
  const codexCheck = f.m._consumeMainToolUseFor({ name: 'cx', agentType: 'codex', wireRouted: true, backend: null });
  rows.push(['codex', true, codexCheck ? codexCheck('toolu_2') : null]);
  assert.deepStrictEqual(rows, [['claude', true, true], ['clodent', true, true], ['codex', true, true]]);
  assert.deepStrictEqual(asked, [['seat', 'toolu_1'], ['seat', 'toolu_1'], ['cx', 'toolu_2']]);
});

test('clodent: a 429 from a clodent seat is not filed against the Claude plan; a claude seat 429 is', async () => {
  const f = mkClodent({ wire: true });
  const noted = [];
  const store = { note: (headers, opts) => { noted.push(opts.status); return null; } };
  for (const type of ['clodent', 'claude']) {
    await f.create('seat', { type });
    f.m._noteQuotaResponse(store, { agent: 'seat', status: type === 'clodent' ? 429 : 529, headers: {} });
    f.stop('seat');
  }
  assert.deepStrictEqual(noted, [529]);
});

test('clodent: a CLODENT_HOME is never registered as a wirescope account; a claude CLAUDE_CONFIG_DIR is', async () => {
  const f = mkClodent();
  const clodentHome = pathReal.join(f.root, 'clodent-home');
  const claudeDir = pathReal.join(f.root, 'claude-dir');
  fsReal.mkdirSync(clodentHome);
  fsReal.mkdirSync(claudeDir);
  await f.create('seat', { sessionEnv: { CLODENT_HOME: clodentHome } });
  f.stop('seat');
  await f.create('seat', { type: 'claude', sessionEnv: { CLAUDE_CONFIG_DIR: claudeDir } });
  f.stop('seat');
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(f.registers, [['http://127.0.0.1:7811', claudeDir]]);
});

test('clodent: disabled tools become exactly the permissions.deny rules in the written settings', async () => {
  const f = mkClodent();
  try {
    await f.create('seat', { disabledTools: ['Write', 'Edit'] });
    assert.strictEqual(f.hooks.length, 1, 'ENTER: one hook settings write');
    const realHooks = createCliHooks({
      REGISTRY_DIR: mkTmpRoot('clodex-clodent-deny-'),
      memoryStore: { list: () => [] },
      getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
      nodeInterp: process.execPath,
    });
    const written = JSON.parse(fsReal.readFileSync(realHooks.setupClaudeHook(...f.hooks[0]), 'utf-8'));
    assert.deepStrictEqual(written.permissions.deny, ['Write', 'Edit']);
  } finally { f.stop('seat'); }
});

test('clodent: an unticked WebFetch is a bare permissions.deny rule, WebSearch left on is absent', async () => {
  const f = mkClodent();
  try {
    await f.create('seat', { disabledTools: ['WebFetch'] });
    assert.strictEqual(f.hooks.length, 1, 'ENTER: one hook settings write');
    const realHooks = createCliHooks({
      REGISTRY_DIR: mkTmpRoot('clodex-clodent-web-deny-'),
      memoryStore: { list: () => [] },
      getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
      nodeInterp: process.execPath,
    });
    const written = JSON.parse(fsReal.readFileSync(realHooks.setupClaudeHook(...f.hooks[0]), 'utf-8'));
    assert.deepStrictEqual(written.permissions.deny, ['WebFetch']);
  } finally { f.stop('seat'); }
});

test('clodent: an unticked tool only the installed clodent lists becomes a deny rule; a saved name it no longer lists is ignored', async () => {
  const learned = ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', 'WebSearch', 'WebFetch', 'Frobnicate'];
  let asks = 0;
  const f = mkClodent({ clodentToolList: async () => { asks++; return { source: 'clodent', reason: null, names: learned, tools: [] }; } });
  try {
    await f.create('seat', { disabledTools: ['Frobnicate', 'OldGone'] });
    assert.strictEqual(f.hooks.length, 1, 'ENTER: one hook settings write');
    assert.deepStrictEqual([asks, f.hooks[0][4], f.hooks[0][18]], [1, ['Frobnicate', 'OldGone'], learned]);
    const realHooks = createCliHooks({
      REGISTRY_DIR: mkTmpRoot('clodex-clodent-learned-deny-'),
      memoryStore: { list: () => [] },
      getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
      nodeInterp: process.execPath,
    });
    const written = JSON.parse(fsReal.readFileSync(realHooks.setupClaudeHook(...f.hooks[0]), 'utf-8'));
    assert.deepStrictEqual(written.permissions.deny, ['Frobnicate']);
  } finally { f.stop('seat'); }
});

test('claude: a claude seat never asks for the clodent tool list', async () => {
  let asks = 0;
  const f = mkClodent({ clodentToolList: async () => { asks++; return { names: ['Frobnicate'] }; } });
  try {
    await f.create('cl', { type: 'claude', disabledTools: ['Frobnicate'] });
    assert.strictEqual(f.hooks.length, 1, 'ENTER: one hook settings write');
    assert.deepStrictEqual([asks, f.hooks[0][18]], [0, null]);
  } finally { f.stop('cl'); }
});

const CLODENT_LIBRARY = {
  skills: [
    { name: 'foo', content: '---\ndescription: Foo it.\n---\nDo foo.\n' },
    { name: 'bar', content: '---\ndescription: Bar it.\n---\nDo bar.\n' },
  ],
  bundleSkills: [{ name: 'baz', content: '---\ndescription: Baz it.\n---\nDo baz.\n' }],
};

test('clodent: library and plugin skills are delivered as SKILL.md files listed in the append prompt, a disabled skill is left out, and no --plugin-dir is passed', async () => {
  const f = mkClodent({ library: CLODENT_LIBRARY });
  try {
    await f.create('seat', { disabledSkills: ['bar'] });
    assert.strictEqual(f.spawns.length, 1, 'ENTER: spawned');
    const skills = pathReal.join(f.skillPluginsDir, 'seat', 'skills');
    const foo = pathReal.join(skills, 'foo', 'SKILL.md');
    const baz = pathReal.join(skills, 'bundle-a:baz', 'SKILL.md');
    assert.deepStrictEqual(fsReal.readdirSync(skills).sort(), ['bundle-a:baz', 'foo']);
    assert.ok(fsReal.existsSync(foo) && fsReal.existsSync(baz));
    assert.strictEqual(fsReal.existsSync(pathReal.join(skills, 'bar')), false);
    assert.strictEqual(fsReal.readFileSync(f.prompt('seat'), 'utf-8'), [
      'IPC|freeze=false|snapshot=null',
      '',
      '# Clodex skills',
      '',
      CATALOG_INTRO,
      '',
      `- bundle-a:baz: Baz it. — ${baz}`,
      `- foo: Foo it. — ${foo}`,
      '',
    ].join('\n'));
    assert.ok(!f.spawns[0].args.includes('--plugin-dir'), 'a clodent argv carries no --plugin-dir');
    assert.deepStrictEqual(f.skillCalls, [['clodent', 'seat', 2]]);
  } finally { f.stop('seat'); }
});

test('clodent: a disabled skill named by its clodex-skills qualified name is left out too', async () => {
  const f = mkClodent({ library: CLODENT_LIBRARY });
  try {
    await f.create('seat', { disabledSkills: ['clodex-skills:foo', 'bundle-a:baz'] });
    assert.deepStrictEqual(fsReal.readdirSync(pathReal.join(f.skillPluginsDir, 'seat', 'skills')), ['bar']);
  } finally { f.stop('seat'); }
});

test('clodent: a user --plugin-dir in the extra args skips skill delivery and clears the seat skill dir', async () => {
  const f = mkClodent({ library: CLODENT_LIBRARY });
  try {
    await f.create('seat', { extraArgs: ['--plugin-dir', '/mine'] });
    assert.strictEqual(f.spawns.length, 1, 'ENTER: spawned');
    assert.deepStrictEqual(f.skillCalls, []);
    assert.strictEqual(fsReal.existsSync(pathReal.join(f.skillPluginsDir, 'seat')), false);
    assert.ok(f.cleanups.some((c) => c[0] === 'skills' && c[1] === 'clodent' && c[2] === 'seat'), 'the clodent skill dir is cleaned');
    assert.strictEqual(fsReal.readFileSync(f.prompt('seat'), 'utf-8'), 'IPC|freeze=false|snapshot=null');
    assert.deepStrictEqual(f.spawns[0].args.filter((a, i, all) => a === '--plugin-dir' || all[i - 1] === '--plugin-dir'), ['--plugin-dir', '/mine']);
  } finally { f.stop('seat'); }
});

function renderSettings(hookArgs) {
  const hookRoot = mkTmpRoot('clodex-clodent-ttl-');
  try {
    const realHooks = createCliHooks({
      REGISTRY_DIR: hookRoot,
      memoryStore: { list: () => [] },
      getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
      nodeInterp: process.execPath,
    });
    return JSON.parse(fsReal.readFileSync(realHooks.setupClaudeHook(...hookArgs), 'utf-8'));
  } finally { fsReal.rmSync(hookRoot, { recursive: true, force: true }); }
}

const cacheKeys = (settings) => Object.fromEntries(Object.entries(settings).filter(([k]) => /cache/i.test(k)));

for (const [label, entry, opts, want, wantFlags] of [
  ['idle clear 600000 gets both keys', { idleClear: { afterMs: 600000 } }, { io: 'stream' }, { cacheTtl: '1h', messageCacheTtl: '5m' }, []],
  ['idle clear 60000 gets both keys', { idleClear: { afterMs: 60000 } }, { io: 'stream' }, { cacheTtl: '1h', messageCacheTtl: '5m' }, []],
  ['idle clear 600001 gets cacheTtl only', { idleClear: { afterMs: 600001 } }, { io: 'stream' }, { cacheTtl: '1h' }, []],
  ['idle clear off gets cacheTtl only', {}, { io: 'stream' }, { cacheTtl: '1h' }, []],
  ['an ephemeral seat with idle clear 300000 gets neither key', { ephemeral: true, idleClear: { afterMs: 300000 } }, { io: 'stream' }, {}, []],
  ['own --message-cache-ttl in the args with idle clear 300000 gets cacheTtl only', { idleClear: { afterMs: 300000 } }, { io: 'stream', extraArgs: ['--message-cache-ttl', '1h'] }, { cacheTtl: '1h' }, ['--message-cache-ttl']],
  ['own --message-cache-ttl=1h in the args with idle clear 300000 gets cacheTtl only', { idleClear: { afterMs: 300000 } }, { io: 'stream', extraArgs: ['--message-cache-ttl=1h'] }, { cacheTtl: '1h' }, ['--message-cache-ttl=1h']],
  ['a claude seat with idle clear 300000 gets no cache keys', { idleClear: { afterMs: 300000 } }, { io: 'stream', type: 'claude' }, {}, []],
  ['a PTY clodent seat with idle clear 300000 gets cacheTtl only', { idleClear: { afterMs: 300000 } }, { io: 'pty' }, { cacheTtl: '1h' }, []],
]) {
  test(`clodent message cache: ${label}`, async () => {
    const f = mkClodent({ entries: { seat: { name: 'seat', ...entry } } });
    await f.create('seat', opts);
    try {
      assert.strictEqual(f.hooks.length, 1, 'ENTER: one hook settings write');
      const written = renderSettings(f.hooks[0]);
      assert.ok(written.hooks && written.statusLine, 'ENTER: the whole generated settings object was rendered');
      assert.deepStrictEqual(cacheKeys(written), want);
      assert.deepStrictEqual(f.spawns[0].args.filter((a) => String(a).startsWith('--message-cache-ttl')), wantFlags);
    } finally { f.stop('seat'); }
  });
}

test('clodent message cache: the spawn-time idle clear reaches the first spawn, and the record carries it to the restart', async () => {
  const entries = { seat: { name: 'seat' } };
  const f = mkClodent({ entries });
  f.m._spawnIdleClear.set('seat', { afterMs: 300000 });
  await f.create('seat', { io: 'stream' });
  f.stop('seat');
  f.m._spawnIdleClear.delete('seat');
  entries.seat.idleClear = { afterMs: 300000 };
  await f.create('seat', { io: 'stream' });
  f.stop('seat');
  assert.strictEqual(f.hooks.length, 2, 'ENTER: first spawn and restart both wrote settings');
  assert.deepStrictEqual(f.hooks.map((h) => cacheKeys(renderSettings(h))), [
    { cacheTtl: '1h', messageCacheTtl: '5m' },
    { cacheTtl: '1h', messageCacheTtl: '5m' },
  ]);
  assert.deepStrictEqual(f.spawns.map((s) => s.args.filter((a) => String(a).startsWith('--message-cache'))), [[], []]);
});

const STREAM_HEAD = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];

async function settle(cond) {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setImmediate(r));
}

for (const [label, lastClear, want] of [
  ['an idle-cleared seat with no turn since starts a fresh conversation', { at: 1, reason: 'idle', pending: true }, 'fresh'],
  ['an idle-cleared seat with a turn since resumes its id', { at: 1, reason: 'idle', pending: false }, 'resume'],
]) {
  test(`stream resume: ${label}`, async () => {
    const f = mkClodent({ entries: { seat: { name: 'seat', type: 'clodent', io: 'stream', sessionId: RESUME, lastClear } } });
    await f.create('seat', { io: 'stream', resumeId: RESUME });
    try {
      assert.strictEqual(f.spawns.length, 1, 'ENTER: one stream spawn');
      const args = f.spawns[0].args;
      assert.deepStrictEqual(args.slice(0, 6), STREAM_HEAD);
      if (want === 'fresh') {
        assert.strictEqual(args[6], '--session-id');
        assert.ok(!args.includes('--resume'), 'no --resume in the argv');
        assert.ok(!args.includes(RESUME), 'the cleared id is not in the argv');
      } else {
        assert.deepStrictEqual(args.slice(6, 8), ['--resume', RESUME]);
      }
    } finally { f.stop('seat'); }
  });
}

function mkRefusing({ stderr, failSecond = false }) {
  const entries = { seat: { name: 'seat', type: 'clodent', io: 'stream', sessionId: RESUME, workspaceId: 'ws', env: { ANTHROPIC_API_KEY: 'sk-test' } } };
  const f = mkClodent({
    entries,
    streamSeat: (o, seat, n) => {
      if (n === 1) {
        seat.stderrTail = stderr;
        setImmediate(() => o.onClose(2, null));
      }
      if (n === 2 && failSecond) throw new Error('second spawn failed');
      return seat;
    },
  });
  entries.seat.cwd = f.cwd;
  const failed = [];
  f.m._sendRespawnFailed = (name, entry, error) => failed.push({ name, error: error.split(' [')[0], kept: entry === entries.seat });
  return { f, failed };
}

test('stream resume: a resume the CLI refuses respawns exactly once as a fresh conversation and keeps the record', async () => {
  const { f, failed } = mkRefusing({ stderr: `clodent: no session ${RESUME}\n` });
  await f.create('seat', { io: 'stream', resumeId: RESUME });
  try {
    await settle(() => f.spawns.length >= 2 && f.m.sessions.has('seat'));
    await settle(() => false);
    assert.strictEqual(f.spawns.length, 2, 'ENTER: the refused resume and one fresh respawn');
    assert.deepStrictEqual(f.spawns[0].args.slice(6, 8), ['--resume', RESUME]);
    assert.strictEqual(f.spawns[1].args[6], '--session-id');
    assert.ok(!f.spawns[1].args.includes('--resume'), 'the respawn carries no --resume');
    assert.ok(f.m.sessions.has('seat'), 'the seat is live again');
    assert.deepStrictEqual(f.removals, []);
    assert.deepStrictEqual(failed, []);
  } finally { f.stop('seat'); }
});

test('stream resume: an early exit without the no-session line is not retried', async () => {
  const { f } = mkRefusing({ stderr: 'clodent: ANTHROPIC_API_KEY is not set\n' });
  await f.create('seat', { io: 'stream', resumeId: RESUME });
  try {
    await settle(() => !f.m.sessions.has('seat'));
    await settle(() => false);
    assert.ok(!f.m.sessions.has('seat'), 'ENTER: the seat exited');
    assert.strictEqual(f.spawns.length, 1);
  } finally { f.stop('seat'); }
});

test('stream resume: a failed fresh respawn yields the failed row and never removes the record', async () => {
  const { f, failed } = mkRefusing({ stderr: `clodent: no session ${RESUME}\n`, failSecond: true });
  await f.create('seat', { io: 'stream', resumeId: RESUME });
  try {
    await settle(() => failed.length > 0);
    await settle(() => false);
    assert.strictEqual(f.spawns.length, 2, 'ENTER: the refused resume and one fresh attempt');
    assert.deepStrictEqual(failed, [{ name: 'seat', error: 'second spawn failed', kept: true }]);
    assert.deepStrictEqual(f.removals, []);
  } finally { f.stop('seat'); }
});

const { createJsonlWatcher } = require('../jsonl-watcher');
const { readerFor } = require('../transcript-readers');

const T_PROMPT = { type: 'user', message: { role: 'user', content: 'review it' } };
const T_TOOL = (i) => ({ type: 'assistant', requestId: `r${i}`, message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${i}`, name: 'Grep', input: {} }] } });
const T_RESULT = (i) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'ok' }] } });
const T_MID_TEXT = { type: 'assistant', requestId: 'rm', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'text', text: 'looking further' }, { type: 'tool_use', id: 'tm', name: 'Grep', input: {} }] } };
const T_REPLY = { type: 'assistant', requestId: 'rz', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } };
const T_TAIL = { type: 'system', subtype: 'turn_duration' };
const AUDIT_TURN = [T_PROMPT, T_TOOL(1), T_RESULT(1), T_TOOL(2), T_RESULT(2), T_TOOL(3), T_RESULT(3), T_TOOL(4), T_RESULT(4), T_TOOL(5), T_RESULT(5), T_TOOL(6), T_RESULT(6), T_TOOL(7), T_RESULT(7), T_REPLY, T_TAIL];

async function clodentTurnRig({ type = 'clodent' } = {}) {
  const f = mkClodent();
  await f.create('seat', { type });
  const s = f.m.sessions.get('seat');
  const edges = [];
  let at = null;
  f.m._sendToSession = (name, ch, _n, state, notify) => { if (ch === 'session-activity') edges.push([at, state, notify]); };
  const { JsonlWatcher } = createJsonlWatcher({ REGISTRY_DIR: f.root });
  const w = new JsonlWatcher('seat', () => {}, () => {}, f.watchers[f.watchers.length - 1].onActivity, () => {}, () => {}, { reader: readerFor('claude') });
  const target = pathReal.join(f.root, 'replay.jsonl');
  fsReal.writeFileSync(target, '');
  w._currentTarget = target;
  w._fd = fsReal.openSync(target, 'r');
  w._position = 0;
  const step = (a, label) => {
    at = label;
    if (a.hook) f.m._routeAttnEntry(s, { turn_hook: a.hook });
    else if (a.attn) f.m._routeAttnEntry(s, a.attn);
    else { fsReal.appendFileSync(target, JSON.stringify(a.rec) + '\n'); w._readLines(); }
    return s.activityState;
  };
  const replay = (recs, first = 1) => recs.forEach((rec, i) => step({ rec }, first + i));
  const done = () => { fsReal.closeSync(w._fd); f.stop('seat'); };
  return { f, s, edges, step, replay, done };
}

test('clodent turn hooks: create passes clodentTurns=true to setupClaudeHook for clodent and false for claude', async () => {
  const f = mkClodent();
  const { hooks } = await claudeAndClodent(f);
  assert.deepStrictEqual([hooks[0][19], hooks[1][19]], [false, true]);
});

test('clodent turn hooks: _onTurnHook and _gateTranscriptActivity — the state after each hook event and transcript record', async () => {
  const r = await clodentTurnRig();
  try {
    const rows = [
      ['UserPromptSubmit', { hook: 'UserPromptSubmit' }, 'thinking'],
      ['tool-only assistant record', { rec: T_TOOL(1) }, 'thinking'],
      ['tool result', { rec: T_RESULT(1) }, 'thinking'],
      ['text assistant record mid-turn', { rec: T_MID_TEXT }, 'thinking'],
      ['tool result flushing the text', { rec: T_RESULT(9) }, 'thinking'],
      ['Stop', { hook: 'Stop' }, 'idle'],
      ['second turn UserPromptSubmit', { hook: 'UserPromptSubmit' }, 'thinking'],
      ['second turn tool record', { rec: T_TOOL(2) }, 'thinking'],
      ['second turn end_turn reply', { rec: T_REPLY }, 'thinking'],
      ['second turn tail record', { rec: T_TAIL }, 'thinking'],
      ['second turn Stop', { hook: 'Stop' }, 'idle'],
      ['Stop without a prior UserPromptSubmit', { hook: 'Stop' }, 'idle'],
      ['third turn UserPromptSubmit', { hook: 'UserPromptSubmit' }, 'thinking'],
      ['SessionStart mid-turn', { hook: 'SessionStart' }, 'idle'],
      ['tool record after the reset', { rec: T_TOOL(3) }, 'idle'],
      ['PreCompact', { attn: { hook_event_name: 'PreCompact', trigger: 'manual' } }, 'idle'],
      ['SessionStart(compact) attn line', { attn: { hook_event_name: 'SessionStart', source: 'compact' } }, 'idle'],
      ['SessionStart(compact) turn line', { hook: 'SessionStart' }, 'idle'],
      ['unknown turn_hook', { hook: 'Bogus' }, 'idle'],
    ];
    const got = rows.map(([label, a]) => [label, r.step(a, label)]);
    assert.deepStrictEqual(got, rows.map(([label, , want]) => [label, want]));
    assert.strictEqual(r.s.compacting, null);
  } finally { r.done(); }
});

test('clodent turn hooks: the audit 17-record turn — two edges at its end without hooks, busy from UserPromptSubmit to Stop with them', async () => {
  const bare = await clodentTurnRig();
  try {
    bare.replay(AUDIT_TURN);
    assert.deepStrictEqual(bare.edges, [[16, 'thinking', false], [17, 'idle', true]]);
  } finally { bare.done(); }

  const r = await clodentTurnRig();
  try {
    r.step({ hook: 'UserPromptSubmit' }, 'UPS');
    r.replay(AUDIT_TURN);
    r.step({ hook: 'Stop' }, 'Stop');
    assert.deepStrictEqual(r.edges, [['UPS', 'thinking', false], [17, 'idle', true]], 'first turn of a session: the end_turn edge closes it, Stop is then a no-op');
    r.edges.length = 0;
    r.step({ hook: 'UserPromptSubmit' }, 'UPS');
    r.replay(AUDIT_TURN, 101);
    r.step({ hook: 'Stop' }, 'Stop');
    assert.deepStrictEqual(r.edges, [['UPS', 'thinking', false], ['Stop', 'idle', true]]);
  } finally { r.done(); }
});

test('clodent turn hooks: a delivery to a busy clodent seat is held as busy and typed at Stop', async () => {
  const r = await clodentTurnRig();
  try {
    const typed = [];
    r.f.m._injectQueueFor = () => ({ enqueue: (t) => typed.push(t) });
    r.step({ hook: 'UserPromptSubmit' }, 'UPS');
    assert.strictEqual(r.f.m._injectHoldReason(r.s), 'busy');
    r.f.m._injectText(r.s, 'hello');
    r.replay([T_TOOL(1), T_RESULT(1), T_MID_TEXT, T_RESULT(2)]);
    assert.deepStrictEqual([typed, r.s._injectQueue.length], [[], 1]);
    r.step({ hook: 'Stop' }, 'Stop');
    assert.deepStrictEqual(typed, ['hello']);
    assert.strictEqual(r.f.m._injectHoldReason(r.s), null);
  } finally { r.done(); }
});

test('clodent turn hooks: a session that never sees Stop is busy from UserPromptSubmit to the end_turn record, and with no hooks at all behaves as before', async () => {
  const r = await clodentTurnRig();
  try {
    for (const turn of [1, 2]) {
      r.step({ hook: 'UserPromptSubmit' }, `UPS${turn}`);
      r.replay([T_PROMPT, T_TOOL(1), T_RESULT(1), T_MID_TEXT, T_RESULT(2), T_REPLY, T_TAIL], turn * 10);
    }
    assert.deepStrictEqual(r.edges, [['UPS1', 'thinking', false], [16, 'idle', true], ['UPS2', 'thinking', false], [26, 'idle', true]]);
  } finally { r.done(); }

  const bare = await clodentTurnRig();
  try {
    bare.replay([T_PROMPT, T_TOOL(1), T_RESULT(1), T_MID_TEXT, T_RESULT(2), T_REPLY, T_TAIL]);
    assert.deepStrictEqual(bare.edges, [[4, 'thinking', false], [5, 'idle', false], [6, 'thinking', false], [7, 'idle', true]]);
  } finally { bare.done(); }
});

test('clodent turn hooks: a claude seat ignores turn_hook lines and its transcript edges pass through', async () => {
  const r = await clodentTurnRig({ type: 'claude' });
  try {
    r.step({ hook: 'UserPromptSubmit' }, 'UPS');
    r.replay([T_TOOL(1), T_RESULT(1), T_MID_TEXT, T_RESULT(2)]);
    r.step({ hook: 'Stop' }, 'Stop');
    assert.deepStrictEqual(r.edges, [[3, 'thinking', false], [4, 'idle', false]]);
  } finally { r.done(); }
});
