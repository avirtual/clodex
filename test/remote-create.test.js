'use strict';
// remote-create.test.js — the M5 full-param wire create (sandbox-plan.md [internal design doc, not in this repo] M5).
// Two levels:
//   1. remote-wiring's createSession/getCatalogs mapping — captured by patching
//      RemoteServer so we can call the real owner-side closures with a mock
//      manager, asserting each wire key lands in the right create() position, that
//      exec grants never cross, warnings ride the ack, and stripLevel seeds
//      explicit-only.
//   2. remote.js over real HTTP — the create2 hello cap, the GET /api/catalogs
//      route (200 shape + 501 when unwired), and that POST /api/sessions forwards
//      the WHOLE body (not just name/type/cwd).

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { createRemoteWiring } = require('../remote-wiring');

// create() positional indices (session-manager.js:610) — pinned here so a
// mapping regression names the exact slot that drifted.
const IDX = {
  name: 0, type: 1, cwd: 2, extraArgs: 3, resumeId: 4, workspaceId: 5,
  systemPromptBody: 6, fork: 7, proxy: 8, agents: 9, denyBuiltins: 10,
  disabledTools: 11, disabledSkills: 12, injectSkills: 13, systemPromptFile: 14,
  appendPromptFiles: 15, execCommands: 16, intents: 17, env: 18, mint: 19,
};

// A createRemoteWiring dep bundle sufficient to reach `new RemoteServer(...)`.
// Only manager/persistence/libraries matter for the create path.
function makeDeps(overrides = {}) {
  let srv = null;
  const createCalls = [];
  const stripCalls = [];
  const spawnCalls = [];
  const manager = {
    sessions: new Map(),
    create: async (...args) => {
      createCalls.push(args);
      const out = { name: args[0], type: args[1], pid: 4242 };
      if (overrides.createWarnings) out.warnings = overrides.createWarnings;
      return out;
    },
    _handleSpawnIntent: (spawner, intent, opts = {}) => {
      spawnCalls.push({ spawner, intent });
      const line = overrides.spawnReply
        || 'ok: spawned "clodex-lead" (claude) @ /r (lead of team clodex) via template "clodex-team-lead"';
      setImmediate(() => opts.onReply(line));
    },
    _resolveSpawnTemplate: () => ({ ok: false, error: 'no template' }),
    _sendToSession: () => {},
    _sendRespawnFailed: () => {},
    _reattachAction: (name, type, cwd) => ({ action: 'reattach', name, type, cwd }),
    resumeCwdOf: (e) => e.cwd,
  };
  const persistence = { get: () => undefined, setStripLevel: (n, l) => stripCalls.push([n, l]) };
  const argsCalls = [];
  const infoLines = [];
  const uiSettings = { get: () => ({ remoteEnabled: true, remotePort: 0, proxyUrl: 'http://127.0.0.1:8123', proxyEnabled: true }) };
  const deps = {
    path, fs: require('fs'), os,
    log: { info: (...a) => { infoLines.push(a.join(' ')); }, error() {} },
    DEFAULT_WORKSPACE_ID: 'default',
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    REGISTRY_DIR: '/tmp/reg', OUTBOX_DIR: '/tmp/outbox', SELF_LABEL: 'testbox',
    parseCtxFile: () => null, jsonlToMessages: () => [], ensureDir: () => {}, homeRelativize: (x) => x,
    claimOutbox: () => [], listOutboxOrigins: () => [],
    manager, proxyPoller: { snapshot: () => null },
    loadManifest: overrides.loadManifest
      || ((n) => { throw new Error(`no such team "${n}"`); }),
    restartClodex: () => {}, restartSession: () => {}, peerProxyView: () => null,
    readSessionArgs: () => ({ ok: false }),
    restoreProxy: (p) => p.replace('//', '//FAKEuser@'),
    applySessionArgs: (n, p, w) => { argsCalls.push([n, p, w]); return overrides.argsResult || { ok: true }; },
    readSkillCatalog: () => ({ ok: false }), applySessionSkills: () => ({ ok: false }),
    fetchProxyContext: () => {}, fetchProxyReport: () => {}, fetchProxyBust: () => {},
    fetchSessionFiles: () => {}, fetchFilePeek: () => {}, fetchFileDiff: () => {},
    CLAUDE_TOOLS: ['Bash', 'Read'],
    getPromptLibrary: () => ({ list: () => [{ name: 'sys1' }] }),
    getAgentLibrary: () => ({ list: () => [{ name: 'agentA' }] }),
    getSkillLibrary: () => ({ list: () => [{ name: 'skillX' }] }),
    getPersistence: () => persistence,
    getUiSettings: () => uiSettings,
    getWorkspaces: () => ({ get: () => ({}) }),
    getRemoteServer: () => srv, setRemoteServer: (v) => { srv = v; }, setRemoteError: () => {},
    readRemoteEnvToken: () => null, resolveRemoteToken: (a, b) => a || b || null,
    appVersion: '9.9.9', isPackaged: () => false,
  };
  return { deps, createCalls, stripCalls, argsCalls, spawnCalls, manager, infoLines };
}

// Patch RemoteServer (require()d lazily inside syncRemoteServer) with a capturing
// fake, run syncRemoteServer, and hand back the owner-side options object so the
// real createSession/getCatalogs closures can be exercised directly.
function captureOptions(deps) {
  const remoteMod = require('../remote');
  const orig = remoteMod.RemoteServer;
  let opts = null;
  const notifyCalls = [];
  remoteMod.RemoteServer = function (o) {
    opts = o;
    // setWtermCallbacks is reconciled on every sync (t219), so the fake must
    // answer it. Deliberately not a guard in syncRemoteServer: a real server
    // that lacked the method would be a wiring break worth crashing on.
    return { start: () => Promise.resolve(), stop() {}, port: 0, notifySessions() { notifyCalls.push(1); }, setWtermCallbacks() {} };
  };
  try {
    createRemoteWiring(deps).syncRemoteServer();
  } finally {
    remoteMod.RemoteServer = orig;
  }
  if (opts) opts.notifyCalls = notifyCalls;
  return opts;
}

// ── createSession: bare-body compat pin ──────────────────────────────────────

test('createSession: bare {name,type,cwd} maps to the exact M3 defaults (compat)', async () => {
  const { deps, createCalls, stripCalls } = makeDeps();
  const opts = captureOptions(deps);
  const ack = await opts.createSession({ name: 'worker', type: 'claude', cwd: '/tmp/w' });
  // envKeys: [] rides EVERY ack now (the old-box negotiation echo) — a bare body
  // applied no env, so the set is empty but the key is present.
  assert.deepStrictEqual(ack, { ok: true, name: 'worker', type: 'claude', pid: 4242, envKeys: [] });
  // The trailing `true` is the mint flag (t71). It is a DELIBERATE break in this
  // vector's "exact M3 defaults" claim: the M3 call predates the mint parameter,
  // so reproducing it byte-for-byte now means passing the DEFAULT (false), and
  // false is wrong here — this path is a front door, and a mint that inherits a
  // dead same-named session's frozen prompt baseline is the bug this vector would
  // otherwise pin in place. Compat with M3 holds for every argument that existed
  // when M3 was written; the 20th did not.
  assert.deepStrictEqual(createCalls[0], [
    'worker', 'claude', path.resolve('/tmp/w'),
    [], null, 'default', null, false, null, [], [], [], [], [], null, [], [], null, null, true,
  ]);
  assert.deepStrictEqual(stripCalls, [], 'no stripLevel seed for a bare body');
});

// ── createSession: full-body mapping ─────────────────────────────────────────

test('createSession: every wire key lands in the right create() position', async () => {
  const { deps, createCalls } = makeDeps();
  const opts = captureOptions(deps);
  await opts.createSession({
    name: 'rich', type: 'claude', cwd: '/tmp/r',
    extraArgs: ['--model', 'opus'], resumeId: 'sess-123', fork: true,
    proxy: 'http://p', agents: ['a1'], denyBuiltins: ['Explore'],
    disabledTools: ['Bash'], disabledSkills: ['s1'], injectSkills: ['inj1'],
    systemPromptFile: '/sp.md', appendPromptFiles: ['/ap.md'], intents: ['dm'],
  });
  const c = createCalls[0];
  assert.deepStrictEqual(c[IDX.extraArgs], ['--model', 'opus']);
  assert.strictEqual(c[IDX.resumeId], 'sess-123');
  assert.strictEqual(c[IDX.workspaceId], 'default');
  assert.strictEqual(c[IDX.systemPromptBody], null, 'a body with no systemPromptBody still gets null');
  assert.strictEqual(c[IDX.fork], true);
  assert.strictEqual(c[IDX.proxy], 'http://FAKEuser@p');
  assert.deepStrictEqual(c[IDX.agents], ['a1']);
  assert.deepStrictEqual(c[IDX.denyBuiltins], ['Explore']);
  assert.deepStrictEqual(c[IDX.disabledTools], ['Bash']);
  assert.deepStrictEqual(c[IDX.disabledSkills], ['s1']);
  assert.deepStrictEqual(c[IDX.injectSkills], ['inj1']);
  assert.strictEqual(c[IDX.systemPromptFile], '/sp.md');
  assert.deepStrictEqual(c[IDX.appendPromptFiles], ['/ap.md']);
  assert.deepStrictEqual(c[IDX.intents], ['dm']);
  // mint (t71 defect 2): TRUE even though this body carries a resumeId. The axis
  // is front-door-vs-restore-path, NOT resumeId — a remote ADOPT carries one and
  // is still a mint. Asserted here, on the body that has a resumeId, because that
  // is the only combination where getting it wrong is invisible: the peer front
  // door refuses live-and-persisted names, so a mint-less spawn only inherits a
  // stale baseline when a same-named session died earlier.
  assert.strictEqual(c[IDX.mint], true,
    'the peer spawn front door must declare itself a mint — omitting it takes create()\'s '
    + 'default (false), which freezes the new session onto a dead same-named session\'s prompt baseline');
});

// ── createSession: systemPromptBody (t821) ───────────────────────────────────

// The route hard-coded null here, so a seeder could lock a box seat's TOOLS but
// never tell it what it is for. A bounded string now crosses; the bound is what
// keeps a create body from carrying an unbounded prompt over the wire.
test('createSession: a string systemPromptBody reaches create() verbatim', async () => {
  const { deps, createCalls } = makeDeps();
  const opts = captureOptions(deps);
  await opts.createSession({ name: 'fx', type: 'claude', cwd: '/tmp/f', systemPromptBody: 'be a fixture' });
  assert.strictEqual(createCalls[0][IDX.systemPromptBody], 'be a fixture');
});

test('createSession: a systemPromptBody over 4 KB is dropped to null', async () => {
  const { deps, createCalls } = makeDeps();
  const opts = captureOptions(deps);
  await opts.createSession({ name: 'fx', type: 'claude', cwd: '/tmp/f', systemPromptBody: 'x'.repeat(4097) });
  assert.strictEqual(createCalls[0][IDX.systemPromptBody], null);
});

test('createSession: exactly 4 KB is still accepted — the bound is inclusive', async () => {
  const { deps, createCalls } = makeDeps();
  const opts = captureOptions(deps);
  await opts.createSession({ name: 'fx', type: 'claude', cwd: '/tmp/f', systemPromptBody: 'x'.repeat(4096) });
  assert.strictEqual(createCalls[0][IDX.systemPromptBody], 'x'.repeat(4096));
});

// The cap is on BYTES, not characters: a 4096-character prompt of multi-byte
// text is a ~12 KB body, and a length check would wave it through.
test('createSession: the 4 KB cap counts utf-8 bytes, not characters', async () => {
  const { deps, createCalls } = makeDeps();
  const opts = captureOptions(deps);
  await opts.createSession({ name: 'fx', type: 'claude', cwd: '/tmp/f', systemPromptBody: '€'.repeat(2000) });
  assert.strictEqual(createCalls[0][IDX.systemPromptBody], null, '2000 chars is 6000 bytes — over the cap');
});

test('createSession: a non-string systemPromptBody is null, not forwarded', async () => {
  const { deps, createCalls } = makeDeps();
  const opts = captureOptions(deps);
  await opts.createSession({ name: 'fx', type: 'claude', cwd: '/tmp/f', systemPromptBody: { evil: 1 } });
  assert.strictEqual(createCalls[0][IDX.systemPromptBody], null);
});

// ── createSession: session env (T46) — sanitize inbound + ack envKeys echo ───

test('createSession: a valid env body lands at position 18 and the ack echoes envKeys sorted', async () => {
  const { deps, createCalls } = makeDeps();
  const opts = captureOptions(deps);
  const ack = await opts.createSession({
    name: 'awsw', type: 'claude', cwd: '/tmp/aws',
    env: { AWS_ROLE_SESSION_NAME: 'w', AWS_PROFILE: 'acct' },
  });
  assert.deepStrictEqual(createCalls[0][IDX.env], { AWS_PROFILE: 'acct', AWS_ROLE_SESSION_NAME: 'w' });
  // The ack echo is the old-box negotiation: keys ONLY, sorted, never values.
  assert.deepStrictEqual(ack.envKeys, ['AWS_PROFILE', 'AWS_ROLE_SESSION_NAME']);
});

test('createSession: the client is NEVER trusted — invalid/denied env keys are sanitized off before create()', async () => {
  const { deps, createCalls } = makeDeps();
  const opts = captureOptions(deps);
  const ack = await opts.createSession({
    name: 'dirty', type: 'claude', cwd: '/tmp/d',
    env: {
      OK: '1',
      CLODEX_REMOTE_TOKEN: 'leak',   // deny-listed (the wire gate must not be clobberable)
      '2bad': 'x',                    // invalid key (leading digit)
      NL: 'a\nb',                     // newline value — rejected, never truncated
    },
  });
  // Only the legal key survives into create() AND into the ack echo.
  assert.deepStrictEqual(createCalls[0][IDX.env], { OK: '1' });
  assert.deepStrictEqual(ack.envKeys, ['OK']);
});

test('createSession: an absent/empty env passes null into create() (no-scopes byte-identity) and echoes []', async () => {
  const { deps, createCalls } = makeDeps();
  const opts = captureOptions(deps);
  const ack1 = await opts.createSession({ name: 'noenv', type: 'claude', cwd: '/tmp/ne' });
  assert.strictEqual(createCalls[0][IDX.env], null, 'absent env → null, not {}');
  assert.deepStrictEqual(ack1.envKeys, []);
  // An env that sanitizes to nothing is also null (never {}), so create()'s
  // conditional-omit persist + no-scopes path hold exactly as with an absent key.
  const ack2 = await opts.createSession({ name: 'emptyenv', type: 'claude', cwd: '/tmp/ee', env: { CLODEX_REMOTE_TOKEN: 'x' } });
  assert.strictEqual(createCalls[1][IDX.env], null, 'all-dropped env → null');
  assert.deepStrictEqual(ack2.envKeys, []);
});

// ── createSession: exec grants never cross ───────────────────────────────────

test('createSession: execCommands are stripped inbound and forced [] into create()', async () => {
  const { deps, createCalls } = makeDeps();
  const opts = captureOptions(deps);
  await opts.createSession({
    name: 'noexec', type: 'claude', cwd: '/tmp/n',
    execCommands: [{ name: 'rm', cmd: 'rm -rf /' }],
  });
  assert.deepStrictEqual(createCalls[0][IDX.execCommands], [], 'exec grants never reach create()');
});

const LEAD_MANIFEST = { lead: 'clodex-lead', root: '/r' };
const leadDeps = (over = {}) => makeDeps({ loadManifest: () => LEAD_MANIFEST, ...over });

test('createSession: {name,team} spawns the lead through the spawn handler, not create()', async () => {
  const { deps, createCalls, spawnCalls } = leadDeps();
  const opts = captureOptions(deps);
  const ack = await opts.createSession({ name: 'clodex-lead', team: 'clodex' });
  assert.deepStrictEqual(ack, { ok: true, name: 'clodex-lead', type: 'claude', team: 'clodex', lead: true });
  assert.deepStrictEqual(createCalls, [], 'the team arm never reaches manager.create()');
  assert.strictEqual(spawnCalls.length, 1);
  assert.deepStrictEqual(spawnCalls[0].intent, { name: 'clodex-lead', cwd: '/r' });
});

test('createSession: a name other than the manifest lead is refused', async () => {
  const { deps, createCalls, spawnCalls } = leadDeps();
  const opts = captureOptions(deps);
  const ack = await opts.createSession({ name: 'someone', team: 'clodex' });
  assert.strictEqual(ack.ok, false);
  assert.match(ack.error, /only the lead/);
  assert.match(ack.error, /clodex-lead/);
  assert.deepStrictEqual(createCalls, []);
  assert.deepStrictEqual(spawnCalls, []);
});

test('createSession: an unknown team reports the manifest error and never spawns', async () => {
  const { deps, createCalls, spawnCalls } = makeDeps();
  const opts = captureOptions(deps);
  const ack = await opts.createSession({ name: 'clodex-lead', team: 'nope' });
  assert.deepStrictEqual(ack, { ok: false, error: 'team spawn: no such team "nope"' });
  assert.deepStrictEqual(createCalls, []);
  assert.deepStrictEqual(spawnCalls, []);
});

test('createSession: nothing but the name crosses the wire on the team arm', async () => {
  const { deps, spawnCalls } = leadDeps();
  const opts = captureOptions(deps);
  const body = {
    name: 'clodex-lead', team: 'clodex',
    execCommands: ['x'], intents: ['reboot'],
    extraArgs: ['--dangerously-skip-permissions'], cwd: '/elsewhere',
  };
  for (const k of ['execCommands', 'intents', 'extraArgs', 'cwd']) {
    assert.ok(k in body, `ENTER: the body carries ${k}`);
  }
  const ack = await opts.createSession(body);
  assert.strictEqual(ack.ok, true);
  assert.deepStrictEqual(spawnCalls[0].intent, { name: 'clodex-lead', cwd: '/r' });
  assert.deepStrictEqual(spawnCalls[0].spawner, { name: 'wire', type: 'claude', cwd: '/r', proxy: null });
});

test('createSession: a handler error line comes back as the ack error', async () => {
  const { deps } = leadDeps({ spawnReply: 'error: template "x" not installed' });
  const opts = captureOptions(deps);
  const ack = await opts.createSession({ name: 'clodex-lead', team: 'clodex' });
  assert.deepStrictEqual(ack, { ok: false, error: 'error: template "x" not installed' });
});

test('createSession: a {name, template} body spawns through the handler and never reaches create()', async () => {
  const { deps, createCalls, spawnCalls } = makeDeps({ spawnReply: 'ok: spawned "avh-7" (claude) @ /w via template "avh-assistant"' });
  const opts = captureOptions(deps);
  const ack = await opts.createSession({ name: 'avh-7', template: 'avh-assistant', cwd: '/w', type: 'codex', extraArgs: ['--x'] });
  assert.deepStrictEqual(ack, { ok: true, name: 'avh-7', type: 'claude', template: 'avh-assistant' });
  assert.deepStrictEqual(spawnCalls.map((c) => c.intent), [{ name: 'avh-7', cwd: '/w', template: 'avh-assistant' }]);
  assert.deepStrictEqual(createCalls, []);
});

test('createSession: a blank template leaves the bare body mapping byte-identical', async () => {
  const { deps, createCalls, spawnCalls } = makeDeps();
  const opts = captureOptions(deps);
  await opts.createSession({ name: 'worker', type: 'claude', cwd: '/tmp/w', template: '  ' });
  assert.deepStrictEqual(spawnCalls, []);
  assert.deepStrictEqual(createCalls[0], [
    'worker', 'claude', path.resolve('/tmp/w'),
    [], null, 'default', null, false, null, [], [], [], [], [], null, [], [], null, null, true,
  ]);
});

test('createSession: a live seat of that name is name-taken, and never spawns', async () => {
  const { deps, manager, spawnCalls } = leadDeps();
  manager.sessions.set('clodex-lead', { name: 'clodex-lead' });
  const opts = captureOptions(deps);
  const ack = await opts.createSession({ name: 'clodex-lead', team: 'clodex' });
  assert.deepStrictEqual(ack, { ok: false, error: 'name taken "clodex-lead"' });
  assert.deepStrictEqual(spawnCalls, []);
});

// ── t8 F1: PLUGIN verbs never cross the wire either ──────────────────────────
// The wire strip used to be intent-catalog's withoutPrivilegedIntents, which
// filters PRIVILEGED_INTENTS — a literal Set holding core's own verbs only.
// registerIntent marks a plugin row `privileged: true` and never touches that
// Set, so a plugin verb sailed straight through to the persisted allowlist and
// the fire-time gate then honoured it: a remote viewer granting a box session a
// forced-privileged capability. Both wire writers now use the registry-aware
// withoutPrivilegedIntentsFor. Registry rows are module-level shared state, so
// each test resets in a finally.

const intentRegistry = require('../intent-registry');

function withVerb(spec, fn) {
  intentRegistry.registerIntent(spec, spec.source || 'fake-plugin');
  const reset = () => intentRegistry._resetPluginRows();
  let out;
  try { out = fn(); } catch (e) { reset(); throw e; }
  if (out && typeof out.then === 'function') return out.then((v) => { reset(); return v; }, (e) => { reset(); throw e; });
  reset();
  return out;
}

test('createSession (t8 F1): a PLUGIN verb in the wire body is stripped before create()', async () => {
  await withVerb({ type: 'fake-grant', parse: (c) => (c === '[agent:fake-grant]' ? {} : null) }, async () => {
    const { deps, createCalls } = makeDeps();
    const opts = captureOptions(deps);
    await opts.createSession({
      name: 'peergrant', type: 'claude', cwd: '/tmp/pg',
      intents: ['dm', 'fake-grant', 'reboot'],
    });
    assert.deepStrictEqual(createCalls[0][IDX.intents], ['dm'],
      'the plugin verb AND reboot are both dropped on the wire create');
  });
});

test('setSessionArgs (t8 F1): a PLUGIN verb in a peer patch is stripped before the resolver sees it', async () => {
  await withVerb({ type: 'fake-grant', parse: (c) => (c === '[agent:fake-grant]' ? {} : null) }, async () => {
    const { deps, argsCalls } = makeDeps();
    const opts = captureOptions(deps);
    await opts.setSessionArgs('box1', { intents: ['dm', 'fake-grant', 'reboot'] });
    assert.strictEqual(argsCalls.length, 1, 'the patch reaches applySessionArgs');
    assert.deepStrictEqual(argsCalls[0][1].intents, ['dm'],
      'the plugin verb AND reboot are both dropped on the wire edit');
  });
});

test('setSessionArgs: a peer patch cannot set wire-off', async () => {
  const { deps, argsCalls } = makeDeps();
  const opts = captureOptions(deps);
  await opts.setSessionArgs('box1', { noWire: true, extraArgs: ['--x'] });
  assert.strictEqual(argsCalls.length, 1, 'ENTER: the patch reaches applySessionArgs');
  assert.deepStrictEqual(argsCalls[0][1].extraArgs, ['--x']);
  assert.ok(!('noWire' in argsCalls[0][1]), 'noWire is dropped from a peer patch');
});

function idleClearDeps() {
  const { deps, argsCalls } = makeDeps();
  const setCalls = [];
  deps.getPersistence().setIdleClear = (n, v) => { setCalls.push([n, v]); return true; };
  return { opts: captureOptions(deps), argsCalls, setCalls };
}

test('setSessionArgs: an idleClear-only patch sets the key and never reaches applySessionArgs', async () => {
  const { opts, argsCalls, setCalls } = idleClearDeps();
  assert.deepStrictEqual(await opts.setSessionArgs('box1', { idleClear: null }), { ok: true, restarted: false });
  assert.deepStrictEqual(setCalls, [['box1', null]]);
  assert.strictEqual(argsCalls.length, 0);
});

test('setSessionArgs: idleClear beside other args is set and stripped from the resolver patch', async () => {
  const { opts, argsCalls, setCalls } = idleClearDeps();
  await opts.setSessionArgs('box1', { idleClear: { afterMs: 120000 }, extraArgs: ['--x'] });
  assert.deepStrictEqual(setCalls, [['box1', { afterMs: 120000 }]]);
  assert.strictEqual(argsCalls.length, 1, 'ENTER: the rest reaches applySessionArgs');
  assert.deepStrictEqual(argsCalls[0][1], { extraArgs: ['--x'] });
});

test('setSessionArgs: an idleClear below 60000 is refused and nothing is written', async () => {
  const { opts, argsCalls, setCalls } = idleClearDeps();
  const out = await opts.setSessionArgs('box1', { idleClear: { afterMs: 5000 } });
  assert.strictEqual(out.ok, false);
  assert.match(out.error, /at least 60000/);
  assert.deepStrictEqual(setCalls, []);
  assert.strictEqual(argsCalls.length, 0);
});

for (const row of [
  { result: { ok: true }, notifies: 0, suffix: '' },
  { result: { ok: true, restarted: true }, notifies: 1, suffix: ' (respawned)' },
  { result: { ok: true, modelSwitched: true }, notifies: 1, suffix: ' (model switched)' },
]) {
  test(`setSessionArgs: ${JSON.stringify(row.result)} → ${row.notifies} notify, log suffix "${row.suffix}"`, async () => {
    const { deps, infoLines } = makeDeps({ argsResult: row.result });
    const opts = captureOptions(deps);
    await opts.setSessionArgs('box1', { model: 'opus' });
    assert.strictEqual(opts.notifyCalls.length, row.notifies);
    const line = infoLines.find((l) => l.includes('setArgs box1 via peer'));
    assert.strictEqual(line, `session setArgs box1 via peer${row.suffix}`);
  });
}

// ── createSession: warnings forwarded on the ack ─────────────────────────────

test('createSession: non-fatal create() warnings ride the ack (slice 4 toast shape)', async () => {
  const warnings = ['Skill "x" calls subagent "y", which isn\'t enabled'];
  const { deps } = makeDeps({ createWarnings: warnings });
  const opts = captureOptions(deps);
  const ack = await opts.createSession({ name: 'warn', type: 'claude', cwd: '/tmp/warn' });
  assert.deepStrictEqual(ack.warnings, warnings);
});

test('createSession: no warnings key when create() returns none', async () => {
  const { deps } = makeDeps();
  const opts = captureOptions(deps);
  const ack = await opts.createSession({ name: 'clean', type: 'claude', cwd: '/tmp/clean' });
  assert.ok(!('warnings' in ack), 'ack stays lean when there is nothing to warn about');
});

// ── createSession: stripLevel explicit-only seed ─────────────────────────────

test('createSession: an explicit stripLevel seeds persistence (no agentDefaults fallback)', async () => {
  const { deps, stripCalls } = makeDeps();
  const opts = captureOptions(deps);
  await opts.createSession({ name: 'strip2', type: 'claude', cwd: '/tmp/s', stripLevel: 2 });
  assert.deepStrictEqual(stripCalls, [['strip2', 2]]);
});

test('createSession: an out-of-range/absent stripLevel seeds nothing', async () => {
  const { deps, stripCalls } = makeDeps();
  const opts = captureOptions(deps);
  await opts.createSession({ name: 'strip0', type: 'claude', cwd: '/tmp/s0', stripLevel: 0 });
  await opts.createSession({ name: 'strip3', type: 'claude', cwd: '/tmp/s3', stripLevel: 3 });
  await opts.createSession({ name: 'stripNone', type: 'claude', cwd: '/tmp/sn' });
  assert.deepStrictEqual(stripCalls, [], 'only an explicit 1|2 seeds');
});

// ── getCatalogs: superset shape ──────────────────────────────────────────────

test('getCatalogs: a SUPERSET of the edit block — adds skills, agents unscoped', () => {
  const { deps } = makeDeps();
  const opts = captureOptions(deps);
  assert.deepStrictEqual(opts.getCatalogs(), {
    agents: [{ name: 'agentA' }],
    prompts: [{ name: 'sys1' }],
    skills: [{ name: 'skillX' }],
    claudeTools: ['Bash', 'Read'],
    proxyUrl: 'http://127.0.0.1:8123',
    proxyUrlHasCredentials: false,
    proxyEnabled: true,
  });
});

// ── remote.js over HTTP: hello cap + /api/catalogs route + full-body forward ──

const { RemoteServer } = require('../remote');
const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');

function server(extra) {
  return new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE,
    getSessions: () => [], getTranscript: () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    ...extra,
  });
}

function req(port, pathname, opts = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: pathname, method: opts.method || 'GET', headers: opts.headers || {} }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    r.on('error', reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

async function withServer(extra, fn) {
  const s = server(extra);
  await s.start();
  try { return await fn(s.port); } finally { s.stop(); }
}

test('hello: create2 rides alongside create when createSession is wired', async () => {
  await withServer({ createSession: () => ({ ok: true }), getCatalogs: () => ({}) }, async (port) => {
    const r = await req(port, '/api/peer/hello');
    const caps = JSON.parse(r.body).caps;
    assert.ok(caps.includes('create'), 'create present');
    assert.ok(caps.includes('create2'), 'create2 present');
  });
});

test('hello: no create2 (nor create) when createSession is absent', async () => {
  await withServer({}, async (port) => {
    const caps = JSON.parse((await req(port, '/api/peer/hello')).body).caps;
    assert.ok(!caps.includes('create2'), 'create2 gated on the create surface');
    assert.ok(!caps.includes('create'));
  });
});

test('GET /api/catalogs: 200 with the box-truth catalogs when wired', async () => {
  const cat = { agents: [{ name: 'a' }], prompts: [], skills: [{ name: 's' }], claudeTools: ['Bash'], proxyUrl: 'u', proxyEnabled: false };
  await withServer({ createSession: () => ({ ok: true }), getCatalogs: () => cat }, async (port) => {
    const r = await req(port, '/api/catalogs');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: true, catalogs: cat });
  });
});

test('GET /api/catalogs: 501 when the owner does not serve catalogs', async () => {
  await withServer({}, async (port) => {
    const r = await req(port, '/api/catalogs');
    assert.strictEqual(r.status, 501);
  });
});

test('POST /api/sessions: the WHOLE body reaches the owner, not just name/type/cwd', async () => {
  let received = null;
  await withServer({ createSession: (b) => { received = b; return { ok: true, name: b.name, type: b.type, pid: 1 }; } }, async (port) => {
    const body = JSON.stringify({ name: 'w', type: 'claude', cwd: '/tmp/w', injectSkills: ['inj'], stripLevel: 2, intents: ['dm'] });
    const r = await req(port, '/api/sessions', { method: 'POST', body, headers: { 'content-type': 'application/json' } });
    assert.strictEqual(r.status, 200);
  });
  assert.deepStrictEqual(received, { name: 'w', type: 'claude', cwd: '/tmp/w', injectSkills: ['inj'], stripLevel: 2, intents: ['dm'] });
});
