'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { createEngine } = require('./lib/engine-isolation');
const { createSessionManager } = require('../session-manager');
const { pathFor, runDirFor } = require('../clodex-paths');
const { HOST_CREDENTIAL_KEYS, withoutHostCredentials } = require('../env-scopes');
const { isFilenameToken, parseAndValidate } = require('../exec-schema');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const ROOT = path.join(__dirname, '..');
const ORDINARY = 'T3013_ORDINARY';
const NODE_ENV = {
  CLODEX_WEB_TOKEN: 'fake-node-web',
  CLODEX_REMOTE_TOKEN: 'fake-node-remote',
  CLODEX_SUITE_TOKEN: 'fake-node-suite',
  CLODEX_WEB_INSECURE: '1',
  CLODEX_REMOTE_INSECURE: '1',
  CLODEX_WEB_TRUSTED_TRANSPORT: '1',
  [ORDINARY]: 'kept',
};
const WATCHED = Object.keys(NODE_ENV);
const watched = (env) => Object.fromEntries(WATCHED.filter((k) => k in env).map((k) => [k, env[k]]));

async function onNode(fn) {
  const saved = WATCHED.map((k) => [k, process.env[k]]);
  Object.assign(process.env, NODE_ENV);
  try { return await fn(); } finally {
    for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

function mkManager({ scopes = { global: {}, workspaces: {} }, spawn = null } = {}) {
  const root = mkTmpRoot('clx-hostcred-');
  const spawns = [];
  const quiet = { info() {}, warn() {}, error() {}, debug() {} };
  const execDir = path.join(root, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  fs.writeFileSync(path.join(execDir, 'digest.json'), JSON.stringify({
    argv: ['/usr/bin/true'], description: 'd', schema: { type: 'object', properties: {} },
  }));
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    fs, path, pathFor, runDirFor, isFilenameToken, parseAndValidate,
    PENDING_DIR: path.join(root, 'pending'),
    MSG_DIR: path.join(root, 'messages'),
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    WIRE_SHADOW: true,
    getPersistence: () => ({
      list: () => [], get: () => ({ execCommands: ['digest'] }), upsert: () => {}, remove: () => {},
      setSessionId: () => {}, setStripLevel: () => {}, setLabel: () => {},
    }),
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getEnvScopes: () => ({ all: () => scopes }),
    getUserDataPath: () => root,
    resolveProxyBase: () => null,
    resolveTeam: () => null,
    gitWorktree: { currentBranch: async () => null },
    lastTranscriptWrite: () => null,
    memoryStore: { list: () => [] },
    composeDigest: () => null,
    registry: { register: () => {}, unregister: () => {} },
    Transport: class { start() {} stop() {} },
    JsonlWatcher: class { start() {} stop() {} },
    pty: {
      spawn: (cmd, _args, opts) => {
        spawns.push({ cmd, env: opts.env });
        return { onData() {}, onExit() {}, write() {}, resize() {}, pid: 999, kill() {} };
      },
    },
    childProcess: { spawn: (cmd, _args, opts) => { spawns.push({ cmd, env: opts.env }); throw new Error('stop'); } },
    os: tmpHomeOs(),
    stripLevelOf: () => 0,
    notifyOS: () => {},
    log: quiet,
  });
  const m = new SessionManager();
  m._sendToSession = () => {};
  m._broadcast = () => {};
  m._injectText = () => {};
  return { m, spawns };
}

async function seatEnv(scopes, sessionEnv = null) {
  return onNode(async () => {
    const { m, spawns } = mkManager({ scopes });
    await m.create('s', 'bash', os.tmpdir(), [], null, 'ws', null, false, null,
      [], [], [], [], [], null, [], [], null, sessionEnv);
    const s = m.sessions.get('s');
    if (s) clearTimeout(s._bootDrainTimer);
    assert.strictEqual(spawns.length, 1, 'ENTER: create() reached pty.spawn');
    return spawns[0].env;
  });
}

test('t3013: a seat create() spawns gets none of the node credentials and keeps an ordinary variable', async () => {
  assert.deepStrictEqual(watched(await seatEnv({ global: {}, workspaces: {} })), { [ORDINARY]: 'kept' });
});

test('t3013: a workspace env scope that names a stripped variable wins; the wire token stays deny-listed', async () => {
  const env = await seatEnv({
    global: {},
    workspaces: { ws: {
      CLODEX_WEB_TOKEN: { value: 'fake-scope-web', secret: true },
      CLODEX_REMOTE_TOKEN: { value: 'fake-scope-remote', secret: true },
      [ORDINARY]: { value: 'scoped', secret: false },
    } },
  });
  assert.deepStrictEqual(watched(env), { CLODEX_WEB_TOKEN: 'fake-scope-web', [ORDINARY]: 'scoped' });
});

test('t3013: a per-session env that names a stripped variable wins', async () => {
  const env = await seatEnv({ global: {}, workspaces: {} }, { CLODEX_WEB_TOKEN: 'fake-session-web' });
  assert.deepStrictEqual(watched(env), { CLODEX_WEB_TOKEN: 'fake-session-web', [ORDINARY]: 'kept' });
});

test('t3013: an exec command child gets none of the node credentials', async () => {
  const env = await onNode(async () => {
    const { m, spawns } = mkManager();
    await m._handleExecIntent({ name: 's', agentType: 'claude', workspaceId: 'ws', cwd: '/tmp' }, 'digest', '{}');
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(spawns.length, 1, 'ENTER: the dispatcher reached spawn');
    return spawns[0].env;
  });
  assert.strictEqual(env.CLODEX_SEAT, 's');
  assert.deepStrictEqual(watched(env), { [ORDINARY]: 'kept' });
});

test('t3013: the voice engine CLI gets none of the node credentials', async () => {
  const env = await onNode(async () => {
    const { m, spawns } = mkManager();
    m._wire = { registerAgent: () => 'http://127.0.0.1:1/agent/v/tok', unregisterAgent: () => {} };
    m.voiceEngineTimings = () => ({ bootSettleMs: 0, bootMaxMs: 0, repaintMaxMs: 0 });
    await m.ensureVoiceEngine();
    assert.deepStrictEqual(spawns.map((s) => s.cmd), ['claude'], 'ENTER: the voice engine spawned');
    return spawns[0].env;
  });
  assert.deepStrictEqual(watched(env), { [ORDINARY]: 'kept' });
});

test('t3013: a home suite run gets none of the node credentials', async () => {
  const root = mkTmpRoot('clx-hostcred-suite-');
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'scripts', 'run-tests.js'), '');
  const env = await onNode(async () => {
    const { m, spawns } = mkManager();
    const out = await m._runTicketSuite({ name: 'tm', root }, { id: 't1' }, root, { merge: true });
    assert.deepStrictEqual([spawns.length, out.error], [1, 'spawn failed: stop'], 'ENTER: the home suite reached spawn');
    return spawns[0].env;
  });
  assert.strictEqual(env.CLODEX_SUITE_KIND, 'post-merge');
  assert.deepStrictEqual(watched(env), { [ORDINARY]: 'kept' });
});

test('t3013: a terminal tab the engine opens gets none of the node credentials', async () => {
  const nodePty = require('node-pty');
  const real = nodePty.spawn;
  const spawns = [];
  nodePty.spawn = (cmd, _args, opts) => {
    spawns.push(opts.env);
    return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {}, pid: undefined };
  };
  try {
    await onNode(() => {
      const tmp = mkTmpRoot('clx-hostcred-eng-');
      const engine = createEngine({
        userDataPath: tmp, log: { info() {}, warn() {}, error() {} },
        seams: { noSeed: true, registryDir: path.join(tmp, 'clodex-home') },
      });
      engine.getDrawerPtys().spawn('ws', null, {});
    });
  } finally { nodePty.spawn = real; }
  assert.strictEqual(spawns.length, 1, 'ENTER: the tab spawned a shell');
  assert.deepStrictEqual(watched(spawns[0]), { [ORDINARY]: 'kept' });
});

test('t3013: withoutHostCredentials removes the listed names from a copy and leaves its input whole', () => {
  const host = { ...NODE_ENV };
  assert.deepStrictEqual([...HOST_CREDENTIAL_KEYS].sort(), WATCHED.filter((k) => k !== ORDINARY).sort());
  assert.deepStrictEqual(withoutHostCredentials(host), { [ORDINARY]: 'kept' });
  assert.deepStrictEqual(host, NODE_ENV);
});

const REVIEWED = [
  ['fallback: engine.js always passes a stripped env', 'drawer-pty.js', `env: withUtf8Charset({ ...(env || process.env), ...((shim && shim.env) || {}), ...(shimmed && nonce ? { __CLODEX_MARK_NONCE: nonce } : {}), TERM: 'xterm-256color' }),`],
  ['the start reads and consumes CLODEX_WORK_ROOT, no spawn', 'engine.js', 'env: process.env, dataDir: REGISTRY_DIR, userDataPath, home: os.homedir(), inBox: runningInSandboxBox(process.env), log,'],
  ['stripped', 'engine.js', 'env: withoutHostCredentials(process.env),'],
  ['stripped', 'engine.js', 'const clodentTools = createClodentTools({ env: withoutHostCredentials(process.env), log });'],
  ['stripped', 'engine.js', `env: { ...withoutHostCredentials(process.env), ELECTRON_RUN_AS_NODE: '1', CLODEX_HOME: REGISTRY_DIR, CLODEX_AGENT_CRED: AGENT_SOCK_CRED },`],
  ['stripped', 'engine.js', 'env: withSeatLogin(withoutHostCredentials(process.env)),'],
  ['zsh shim builder: only ZDOTDIR is read, nothing is copied', 'engine.js', 'env: process.env,'],
  ['git with hooks off', 'git-worktree.js', `await git(repo, ['fetch', '--quiet'], { timeout: FETCH_TIMEOUT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });`],
  ['node --check parses the file, never runs it', 'git-worktree.js', `execFile(process.execPath, ['--check', file], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000 }, (err, _stdout, stderr) => {`],
  ['stripped', 'git-worktree.js', `child = spawn('npm', ['run', script], { cwd: dir, env: env || withoutHostCredentials(process.env), stdio: ['ignore', 'ignore', 'pipe'], detached: true });`],
  ['ps', 'headless-lock.js', `return { ...process.env, LC_ALL: 'C', TZ: 'UTC' };`],
  ['the node itself, started again by its own command', 'headless-main.js', 'launchBackground({ script: __filename, home: defaultClodexHome(), userDataPath, env: process.env })'],
  ['restart policy reads it, no spawn', 'headless-main.js', 'env: process.env,'],
  ['electron helper child of the desktop app', 'main.js', 'script, extraArgs, env: process.env,'],
  ['allowlisted by ENV_KEEP before the spawn', 'operator-assistant-service.js', 'plan.preflight({ env: supervisorOptions.env || process.env });'],
  ['allowlisted by ENV_KEEP before the spawn', 'operator-assistant-supervisor.js', `procs = ['desk'], channelEnv = null, budgetFuseUsd = BUDGET_FUSE_USD, env: baseEnv = process.env, hostPid = process.pid,`],
  ['stripped', 'session-manager.js', `|| (() => childProcess.execFileSync(adapterFor('clodent').cmd, ['--version'], { timeout: 3000, encoding: 'utf-8', env: withoutHostCredentials(process.env) }));`],
  ['stripped', 'session-manager.js', 'const baseEnv = withSeatLogin(withoutHostCredentials(process.env));'],
  ['stripped', 'session-manager.js', `const env = withUtf8Charset({ ...withSeatLogin(withoutHostCredentials(process.env)), TERM: 'xterm-256color' });`],
  ['stripped', 'session-manager.js', '...withoutHostCredentials(process.env),'],
  ['git with hooks off', 'suite-snapshot.js', `for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;`],
  ['stripped', 'team-tickets.js', 'return { regenPaths, regenRun: { link: (dir) => this._linkWorktreeNodeModules(team.root, dir), env: withoutHostCredentials(process.env) } };'],
  ['stripped', 'team-tickets.js', `...Object.fromEntries(Object.entries(withoutHostCredentials(process.env)).filter(([k]) => !k.startsWith('CLODEX_SUITE_') && !(files && (k === 'CLODEX_TEST_LOCK' || k === 'CLODEX_TEST_SLOW_ADVISORY')))),`],
  ['the proxy, not a seat child', 'wirescope-supervisor.js', '...process.env,'],
  ['developer script, run by hand', 'scripts/assistant-cli-probe.js', `const { CLAUDE_SECURESTORAGE_CONFIG_DIR: _login, ...contained } = envFor({ base: { ...process.env, HOME: dir('home') }, configDir, channel: channel.env });`],
  ['child of an exec command or a suite run: already stripped', 'scripts/clodex-ctl-admin.js', `env: childEnv(process.env), encoding: 'utf8', timeout: 8000,`],
  ['child of an exec command or a suite run: already stripped', 'scripts/clodex-monitor.js', 'const commandEnv = { ...process.env };'],
  ['child of an exec command or a suite run: already stripped', 'scripts/clodex-monitor.js', 'const { CLODEX_AGENT_CRED: agentCred, ...watcherEnv } = process.env;'],
  ['child of an exec command or a suite run: already stripped', 'scripts/clodex-run-tests.js', `const wrapped = seatWrapped([process.execPath, theirs], { ...ledgerEnv({ ...process.env, ...teamEnv, CLODEX_RUN_TESTS_REEXEC: '1' }), ...routeEnv, ELECTRON_RUN_AS_NODE: '1' });`],
  ['child of an exec command or a suite run: already stripped', 'scripts/clodex-run-tests.js', `...ledgerEnv({ ...process.env, ...teamEnv }, process.env.CLODEX_RUN_TESTS_REEXEC === '1'),`],
  ['child of an exec command or a suite run: already stripped', 'scripts/clodex-team.js', `encoding: 'utf8', timeout: 2000, env: { ...process.env, LC_ALL: 'C' },`],
  ['developer script, run by hand', 'scripts/electron-smoke.js', `env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },`],
  ['developer script, run by hand', 'scripts/explore/capture-cli.js', `const env = { ...process.env, TERM: 'xterm-256color' };`],
  ['developer script, run by hand', 'scripts/explore/capture-menu.js', `const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };`],
  ['developer script, run by hand', 'scripts/explore/capture-split.js', `const env = { ...process.env, TERM: 'xterm-256color', ...(extra || {}) };`],
  ['developer script, run by hand', 'scripts/explore/capture-status.js', `const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };`],
  ['developer script, run by hand', 'scripts/explore/split-live.js', `env: Object.fromEntries(Object.entries({ ...process.env, TERM: 'xterm-256color' }).filter(([k]) => !SESSION_VARS.includes(k))),`],
  ['developer script, run by hand', 'scripts/explore/subq-probe.js', 'const env = { ...process.env, ...extra };'],
  ['developer script, run by hand or by the release', 'scripts/host-lock-probe.js', 'return runProbe({ target, env: { ...process.env } });'],
  ['developer script, run by hand', 'scripts/inspector-probe.js', `const env = { ...process.env, CLODEX_PROBE_DATA: path.join(work, 'data') };`],
  ['developer script, run by hand or by the release', 'scripts/pty-leak-probe.js', `env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },`],
  ['child of an exec command or a suite run: already stripped', 'scripts/run-tests.js', `return { ...process.env, LC_ALL: 'C', TZ: 'UTC' };`],
  ['child of an exec command or a suite run: already stripped', 'scripts/run-tests.js', 'const childEnv = { ...process.env };'],
  ['git with hooks off', 'plugins/git-branches/engine.js', 'const env = Object.assign({}, process.env);'],
  ['git with hooks off', 'plugins/workbench/git-scm.js', "const r = await git(cwd, ['remote', 'show', '-n', '--', name], { env: { ...process.env, LC_ALL: 'C' } });"],
  ['child of a seat: already stripped', 'cli/bin/clodex-mcp.js', 'env: { ...process.env },'],
];

const WHOLE = 'process\\.env(?![\\w.\\[])';
const SITE_RE = new RegExp(`\\.\\.\\.[^,;]*${WHOLE}|\\benv: [^,;]*${WHOLE}|\\bObject\\.(?:assign|entries|fromEntries)\\([^;]*${WHOLE}|\\{[^}]*\\} = ${WHOLE}|withoutHostCredentials\\(${WHOLE}`);
const sitesOf = (src) => src.split('\n').map((l) => l.trim()).filter((l) => !l.startsWith('//') && SITE_RE.test(l));

function scannedFiles() {
  const out = fs.readdirSync(ROOT).filter((f) => f.endsWith('.js'));
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel); } else if (e.name.endsWith('.js')) out.push(rel);
    }
  };
  for (const dir of ['scripts', 'plugins', 'cli/bin']) walk(dir);
  return out;
}

test('t3013: the site scan recognises every way the host environment is handed on whole', () => {
  const rows = [
    ['const env = { ...process.env };', true],
    ['env: { A: 1, ...process.env, B: 2 },', true],
    ['env: withUtf8Charset({ ...(env || process.env), TERM: t }),', true],
    ['env: process.env,', true],
    ['env: withoutHostCredentials(process.env),', true],
    ['const baseEnv = withoutHostCredentials(process.env);', true],
    ['const env = Object.assign({}, process.env);', true],
    ['for (const [k, v] of Object.entries(process.env)) use(k);', true],
    ['const { A: a, ...rest } = process.env;', true],
    ['const p = { ...x, PATH: process.env.PATH };', false],
    ['env: { PATH: process.env.PATH },', false],
    ['if (gate(process.env)) return;', false],
    ['// { ...process.env } in prose', false],
  ];
  for (const [line, want] of rows) assert.deepStrictEqual(sitesOf(line), want ? [line] : [], line);
});

test('t3013: every place a root module, script or plugin hands the host environment on whole is on the reviewed list', () => {
  const found = [];
  for (const file of scannedFiles()) {
    for (const line of sitesOf(fs.readFileSync(path.join(ROOT, file), 'utf8'))) found.push(`${file}: ${line}`);
  }
  assert.deepStrictEqual(found.sort(), REVIEWED.map(([, file, line]) => `${file}: ${line}`).sort(),
    'a new site: strip it with withoutHostCredentials (env-scopes.js) if the child runs for a seat, then add it here with its verdict');
  for (const [verdict, file, line] of REVIEWED) {
    assert.strictEqual(line.includes('withoutHostCredentials(process.env)'), verdict === 'stripped', `${file}: ${line}`);
  }
});
