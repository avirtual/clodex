'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { readEnvFile } = require('../env-file');
const { remoteEnvPath, readRemoteEnvToken, writeRemoteEnvToken, hasRemoteEnvToken } = require('../remote-token');
const { createRemoteWiring } = require('../remote-wiring');
const { createSandbox } = require('../sandbox');
const { NODE_SECRETS, takeNodeSecrets } = require('../node-secrets');

const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const FAKE_LINE = 'CLODEX_REMOTE_TOKEN=fake-token-for-test\n';

function unreadableRemoteEnv() {
  const dir = mkTmpRoot('tokfile-');
  const file = remoteEnvPath(dir);
  fs.writeFileSync(file, FAKE_LINE, { mode: 0o600 });
  fs.chmodSync(file, 0o000);
  return { dir, file, cleanup: () => { try { fs.chmodSync(file, 0o600); } catch {} fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('readEnvFile: an existing file at mode 000 throws with its errno; a missing one is {}', { skip: asRoot && 'root reads every file' }, () => {
  const { dir, file, cleanup } = unreadableRemoteEnv();
  try {
    assert.throws(() => readEnvFile(file), (e) => e.code === 'EACCES');
    assert.deepStrictEqual(readEnvFile(path.join(dir, 'absent.env')), {});
  } finally { cleanup(); }
});

test('remote-token: an unreadable remote.env throws naming the file and errno, is never rewritten, and hasToken is false', { skip: asRoot && 'root reads every file' }, () => {
  const { dir, file, cleanup } = unreadableRemoteEnv();
  try {
    assert.throws(() => readRemoteEnvToken(dir), (e) => e.message.includes(file) && e.message.includes('EACCES') && !e.message.includes('fake-token'));
    assert.throws(() => writeRemoteEnvToken(dir, 'another-fake'), (e) => e.code === 'EACCES');
    assert.strictEqual(hasRemoteEnvToken(dir), false);
    fs.chmodSync(file, 0o600);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), FAKE_LINE, 'the write path left the unreadable file alone');
  } finally { cleanup(); }
});

function wiring(userDataPath) {
  let srv = null;
  const errors = [];
  const logged = [];
  const warned = [];
  const deps = {
    path, fs, os,
    log: { info() {}, warn: (tag, msg) => { warned.push(msg); }, error: (tag, msg) => { logged.push(msg); } },
    DEFAULT_WORKSPACE_ID: 'default',
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    REGISTRY_DIR: userDataPath, OUTBOX_DIR: path.join(userDataPath, 'outbox'), SELF_LABEL: 'testbox',
    parseCtxFile: () => null, jsonlToMessages: () => [], ensureDir: () => {}, homeRelativize: (x) => x,
    claimOutbox: () => [], listOutboxOrigins: () => [],
    manager: { sessions: new Map(), windowForWorkspace: () => null, _broadcast() {} },
    proxyPoller: { snapshot: () => null },
    restartClodex: () => {}, restartSession: () => {}, peerProxyView: () => null,
    readSessionArgs: () => ({ ok: false }), applySessionArgs: () => ({ ok: true }),
    readSkillCatalog: () => ({ ok: false }), applySessionSkills: () => ({ ok: false }),
    fetchProxyContext: () => {}, fetchProxyReport: () => {}, fetchProxyBust: () => {},
    fetchSessionFiles: () => {}, fetchFilePeek: () => {}, fetchFileDiff: () => {},
    CLAUDE_TOOLS: ['Bash'],
    getPromptLibrary: () => ({ list: () => [] }),
    getAgentLibrary: () => ({ list: () => [] }),
    getSkillLibrary: () => ({ list: () => [] }),
    getPersistence: () => ({ get: () => undefined }),
    getUiSettings: () => ({ get: () => ({ remoteEnabled: true, remotePort: 0, peerShellEnabled: false, peers: [] }) }),
    getWorkspaces: () => ({ get: () => ({}) }),
    getDrawerPtys: () => null,
    getRemoteServer: () => srv, setRemoteServer: (v) => { srv = v; }, setRemoteError: (v) => { errors.push(v); },
    readRemoteEnvToken: () => readRemoteEnvToken(userDataPath),
    resolveRemoteToken: (a, b) => a || b || null,
    appVersion: '9.9.9', isPackaged: () => false,
  };
  const built = [];
  let stops = 0;
  const remoteMod = require('../remote');
  const orig = remoteMod.RemoteServer;
  remoteMod.RemoteServer = function (opts) {
    built.push(opts.token);
    const fake = {
      running: false,
      start() { fake.running = true; return Promise.resolve(); },
      stop() { stops++; fake.running = false; },
      port: 0, basePath: '', notifySessions() {}, setWtermCallbacks() {},
    };
    return fake;
  };
  return {
    wiring: createRemoteWiring(deps),
    built, errors, logged, warned,
    stops: () => stops,
    server: () => srv,
    restore() { remoteMod.RemoteServer = orig; },
  };
}

const settle = () => new Promise((r) => setImmediate(r));

test('syncRemoteServer: an unreadable remote.env starts no server, sets the remote error with file and errno, and stops a running one', { skip: asRoot && 'root reads every file' }, async () => {
  const { dir, file, cleanup } = unreadableRemoteEnv();
  const f = wiring(dir);
  try {
    f.wiring.syncRemoteServer();
    await settle();
    assert.strictEqual(f.built.length, 0, 'no RemoteServer was constructed');
    assert.strictEqual(f.server(), null);
    const last = f.errors[f.errors.length - 1];
    assert.ok(last && last.includes(file) && last.includes('EACCES'), 'remote:status error names the file and the errno');
    assert.ok(!last.includes('fake-token'));
    assert.ok(f.logged.some((m) => m.includes(file)), 'the failure is logged');

    fs.chmodSync(file, 0o600);
    f.wiring.syncRemoteServer();
    await settle();
    assert.deepStrictEqual(f.built, ['fake-token-for-test'], 'readable again: the server starts gated');
    assert.strictEqual(f.errors[f.errors.length - 1], null);

    fs.chmodSync(file, 0o000);
    f.wiring.syncRemoteServer();
    await settle();
    assert.strictEqual(f.stops(), 1, 'the running server was stopped');
    assert.strictEqual(f.server(), null);
    assert.ok(f.errors[f.errors.length - 1].includes('EACCES'));
  } finally { f.restore(); cleanup(); }
});

test('syncRemoteServer: an absent remote.env keeps today\'s behaviour, a server with no token and no error', async () => {
  const dir = mkTmpRoot('tokfile-absent-');
  const f = wiring(dir);
  try {
    f.wiring.syncRemoteServer();
    await settle();
    assert.deepStrictEqual(f.built, [null]);
    assert.strictEqual(f.errors[f.errors.length - 1], null);
  } finally { f.restore(); fs.rmSync(dir, { recursive: true, force: true }); }
});

const PLAIN_EMPTY = 'not serving: CLODEX_REMOTE_TOKEN is set but empty';
const FILE_EMPTY = 'not serving: CLODEX_REMOTE_TOKEN_FILE is set but empty';
const WIRE_ROWS = [
  { row: 'absent', env: {}, built: [null], warned: [] },
  { row: 'empty plain', env: { CLODEX_REMOTE_TOKEN: '' }, built: [], warned: [PLAIN_EMPTY] },
  { row: 'spaces plain', env: { CLODEX_REMOTE_TOKEN: '   ' }, built: [], warned: [PLAIN_EMPTY] },
  { row: 'empty file variable', env: { CLODEX_REMOTE_TOKEN_FILE: '' }, built: [], warned: [FILE_EMPTY] },
  { row: 'blank file variable', env: { CLODEX_REMOTE_TOKEN_FILE: ' \t ' }, built: [], warned: [FILE_EMPTY] },
  { row: 'blank plain, remote.env token', env: { CLODEX_REMOTE_TOKEN: '  ' }, stored: 'fake-stored', built: ['fake-stored'], warned: [] },
  { row: 'blank file variable, good plain', env: { CLODEX_REMOTE_TOKEN_FILE: '', CLODEX_REMOTE_TOKEN: 'fake-plain' }, built: ['fake-plain'], warned: [] },
  { row: 'good plain', env: { CLODEX_REMOTE_TOKEN: 'fake-good' }, built: ['fake-good'], warned: [] },
  { row: 'blank plain, good file', env: { CLODEX_REMOTE_TOKEN: '  ' }, tokenFile: 'tok-made-up-1', built: ['tok-made-up-1'], warned: [], electron: { built: [], warned: [PLAIN_EMPTY] } },
];

for (const host of ['headless', 'electron']) {
  for (const r of WIRE_ROWS) {
    test(`wire token setting, ${host} host: ${r.row}`, async () => {
      const saved = new Map([...NODE_SECRETS, ...NODE_SECRETS.map((n) => `${n}_FILE`)].map((n) => [n, process.env[n]]));
      for (const n of saved.keys()) delete process.env[n];
      Object.assign(process.env, r.env);
      const dir = mkTmpRoot('tokfile-blank-');
      if (r.tokenFile) {
        process.env.CLODEX_REMOTE_TOKEN_FILE = path.join(dir, 'wire-token');
        fs.writeFileSync(process.env.CLODEX_REMOTE_TOKEN_FILE, `${r.tokenFile}\n`, { mode: 0o600 });
      }
      const { built, warned } = (host === 'electron' && r.electron) || r;
      if (r.stored) writeRemoteEnvToken(dir, r.stored);
      const f = wiring(dir);
      try {
        if (host === 'headless') takeNodeSecrets(process.env, { log: { info() {}, warn() {}, error() {} } });
        f.wiring.syncRemoteServer();
        await settle();
        assert.deepStrictEqual(f.built, built);
        assert.strictEqual(!!f.server(), built.length === 1);
        assert.deepStrictEqual(f.warned, warned);
        assert.strictEqual(f.errors[f.errors.length - 1], warned[0] || null);
      } finally {
        f.restore();
        takeNodeSecrets({}, { log: {} });
        for (const [n, v] of saved) { if (v === undefined) delete process.env[n]; else process.env[n] = v; }
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

function okSpawn() {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => child.emit('exit', 0));
    return child;
  };
}

function fakeSettings() {
  let state = { peers: [] };
  return { _state: () => state, get() { return { ...state }; }, set(p) { state = { ...state, ...p }; return state; } };
}

test('sandbox up: one failed read of auth.env fails up naming the file and writes nothing; the next up keeps the same tokens', async (t) => {
  const ud = mkTmpRoot('tokfile-box-');
  const registry = mkTmpRoot('tokfile-reg-');
  const authFile = path.join(ud, 'sandbox', 'auth.env');
  fs.mkdirSync(path.dirname(authFile), { recursive: true });
  const seeded = 'CLAUDE_CODE_OAUTH_TOKEN=fake-login\nCLODEX_REMOTE_TOKEN=fake-wire-token-1234567890\nCLODEX_WEB_TOKEN=fake-web-token-1234567890\n';
  fs.writeFileSync(authFile, seeded, { mode: 0o600 });
  const settings = fakeSettings();
  const sb = createSandbox({ registryDir: registry, spawn: okSpawn(), getUiSettings: () => settings, getUserDataPath: () => ud, isPortInUse: () => Promise.resolve(false) });
  const realRead = fs.readFileSync;
  let failed = 0;
  const m = mock.method(fs, 'readFileSync', function (file, ...rest) {
    if (failed === 0 && String(file) === authFile) { failed++; throw Object.assign(new Error('too many open files'), { code: 'EMFILE' }); }
    return realRead.call(fs, file, ...rest);
  });
  t.after(() => { m.mock.restore(); fs.rmSync(ud, { recursive: true, force: true }); fs.rmSync(registry, { recursive: true, force: true }); });
  const r = await sb.up();
  assert.strictEqual(r.ok, false);
  assert.ok(r.error.includes(authFile) && r.error.includes('EMFILE'), 'the error names the file and the errno');
  assert.ok(!r.error.includes('fake-'), 'no token value in the error');
  assert.strictEqual(failed, 1, 'the injected failure was the read up() made');
  assert.strictEqual(fs.readFileSync(authFile, 'utf8'), seeded, 'auth.env bytes are unchanged');
  assert.strictEqual(fs.existsSync(sb.composePath()), false, 'no compose file was written');
  assert.deepStrictEqual(settings._state().peers, [], 'no peer row was written');

  const again = await sb.up();
  assert.strictEqual(again.ok, true);
  assert.strictEqual(fs.readFileSync(authFile, 'utf8'), seeded, 'a working read keeps the seeded tokens and login');
  assert.strictEqual(settings._state().peers[0].token, 'fake-wire-token-1234567890');
});
