'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { spawnText } = require('./lib/run-ahead');
const { seatWrapFor, seatProfile, SEAT_WRAP_ENV, SANDBOX_EXEC, SANDBOX_SKIP_REASON, EXEC_SECRET_ENV } = require('../exec-seat-wrap');
const { buildCredentialSandbox } = require('../credential-sandbox');
const { validateExecDef } = require('../exec-schema');
const { withoutHostCredentials } = require('../env-scopes');

const ROOT = path.join(__dirname, '..');
const MONITOR = path.join(ROOT, 'scripts', 'clodex-monitor.js');
const RUN_TESTS = path.join(ROOT, 'scripts', 'clodex-run-tests.js');
const DEFS = ['clodex-monitor', 'clodex-run-tests'].map((n) => path.join(ROOT, 'resources', 'library', 'exec', `${n}.json`));
const DARWIN = process.platform === 'darwin';
const darwinOnly = { skip: DARWIN ? false : 'sandbox-exec is macOS only' };
const SECRET = 'AKIA-FAKE-T3148-SECRET';
const TOKEN = 'TOKEN-T3148';
const SANDBOX_APPLY_RE = /sandbox_apply: Operation not permitted/;
const NESTED = DARWIN && spawnSync(SANDBOX_EXEC, ['-p', '(version 1)(allow default)(deny file-read* (literal "/nonexistent-t3148"))', '/usr/bin/true'], { timeout: 20000, killSignal: 'SIGKILL' }).status !== 0;

function fakeHome() {
  const home = mkTmpRoot('t3148-home-');
  fs.mkdirSync(path.join(home, '.aws'), { recursive: true });
  fs.writeFileSync(path.join(home, '.aws', 'credentials'), `${SECRET}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(home, 'plain.txt'), 'PLAIN-OK\n');
  const registry = path.join(home, '.clodex');
  fs.mkdirSync(path.join(registry, 'sessions', 'a'), { recursive: true });
  fs.writeFileSync(path.join(registry, 'sessions', 'a', 'client-token'), `${TOKEN}\n`);
  return { home, registry, cred: path.join(home, '.aws', 'credentials'), token: path.join(registry, 'sessions', 'a', 'client-token') };
}

function wrapFor(fx) {
  return seatWrapFor({ guard: buildCredentialSandbox({ registryDir: fx.registry, list: ['~/.aws'], home: fx.home }), home: fx.home, platform: 'darwin' });
}

function under(wrap, argv, env = process.env) {
  const full = wrap ? [...wrap.argv, ...argv] : argv;
  const r = spawnSync(full[0], full.slice(1), { encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL', env });
  return { out: r.stdout.trim(), err: r.stderr.trim(), code: r.status };
}

test('seatWrapFor: no wrapper off macOS or where the guard carries no sandbox; the env names are the guard\'s denied variables plus the exec secrets', () => {
  const fx = fakeHome();
  try {
    const guard = buildCredentialSandbox({ registryDir: fx.registry, list: ['~/.aws'], home: fx.home });
    assert.strictEqual(seatWrapFor({ guard, home: fx.home, platform: 'linux' }), null);
    assert.strictEqual(seatWrapFor({ guard: buildCredentialSandbox({ registryDir: fx.registry, list: ['~/.aws'], home: fx.home, inBox: true }), home: fx.home, platform: 'darwin' }), null);
    const w = seatWrapFor({ guard, home: fx.home, platform: 'darwin' });
    assert.deepStrictEqual([w.argv[0], w.argv[1], w.argv.length, w.env], [SANDBOX_EXEC, '-p', 3, ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'CLODEX_CLIENT_TOKEN', 'CLODEX_AGENT_CRED']]);
    assert.deepStrictEqual(seatWrapFor({ guard: buildCredentialSandbox({ registryDir: fx.registry, list: [], home: fx.home }), home: fx.home, platform: 'darwin' }).env, EXEC_SECRET_ENV);
    assert.deepStrictEqual(w.argv[2].split('\n').slice(0, 2), ['(version 1)', '(allow default)']);
    assert.strictEqual(SEAT_WRAP_ENV, 'CLODEX_SEAT_WRAP');
  } finally { fs.rmSync(fx.home, { recursive: true, force: true }); }
});

test('seatProfile: a literal path gets literal+subpath at both its given and real spelling, a glob becomes an anchored raw regex', () => {
  const dir = mkTmpRoot('t3148-prof-');
  try {
    fs.mkdirSync(path.join(dir, 'real'));
    fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'link'));
    const p = seatProfile({ denyRead: [path.join(dir, 'link', 'f.txt'), path.join(dir, 'link', 's*', 'k.json')], denyWrite: ['~/.zshrc', '/h/deep/**/k[12].pem'], home: '/h', fsImpl: fs });
    const real = fs.realpathSync(path.join(dir, 'real'));
    assert.strictEqual(p, [
      '(version 1)',
      '(allow default)',
      `(deny file-read* (literal "${path.join(dir, 'link', 'f.txt')}") (subpath "${path.join(dir, 'link', 'f.txt')}") (literal "${real}/f.txt") (subpath "${real}/f.txt")`
        + ` (regex #"^${path.join(dir, 'link').replace(/[.]/g, '\\.')}/s[^/]*/k\\.json(/.*)?$") (regex #"^${real.replace(/[.]/g, '\\.')}/s[^/]*/k\\.json(/.*)?$"))`,
      '(deny file-write* (literal "/h/.zshrc") (subpath "/h/.zshrc") (regex #"^/h/deep/.*/k[12]\\.pem(/.*)?$"))',
    ].join('\n'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the wrapper denies the listed file and a registry glob through an unresolved tmp path, allows an unlisted one, and refuses a write into the data dir', darwinOnly, () => {
  const fx = fakeHome();
  try {
    const w = wrapFor(fx);
    assert.strictEqual(under(null, ['cat', fx.cred]).out, SECRET, 'ENTER: unwrapped, the file reads');
    const denied = under(w, ['cat', fx.cred]);
    assert.strictEqual(denied.out, '', denied.err);
    if (NESTED) {
      assert.deepStrictEqual([denied.code, SANDBOX_APPLY_RE.test(denied.err)], [71, true], `inside a sandbox the wrapper fails closed: ${denied.err}`);
      return;
    }
    assert.strictEqual(denied.code, 1, denied.err);
    assert.match(denied.err, /Operation not permitted/);
    assert.strictEqual(under(w, ['cat', fx.token]).out, '', 'sessions/*/client-token is a glob rule');
    assert.strictEqual(under(w, ['cat', path.join(fx.home, 'plain.txt')]).out, 'PLAIN-OK');
    assert.notStrictEqual(under(w, ['/bin/sh', '-c', `echo x > ${fx.registry}/sessions/a/new.txt`]).code, 0, 'the data dir is write-denied');
    assert.strictEqual(fs.existsSync(path.join(fx.registry, 'sessions', 'a', 'new.txt')), false);
  } finally { fs.rmSync(fx.home, { recursive: true, force: true }); }
});

test('the seat profile lets a run append to and rotate projects/suite-runs-seat.jsonl and refuses an append to logs/suite-runs.jsonl', darwinOnly, (t) => {
  if (NESTED) { t.skip(SANDBOX_SKIP_REASON); return; }
  const fx = fakeHome();
  try {
    for (const d of ['logs', 'projects']) fs.mkdirSync(path.join(fx.registry, d));
    const home = path.join(fx.registry, 'logs', 'suite-runs.jsonl');
    const seat = path.join(fx.registry, 'projects', 'suite-runs-seat.jsonl');
    const append = (wrap, file) => under(wrap, ['/bin/sh', '-c', `echo row >> ${file}`]);
    assert.strictEqual(append(null, home).code, 0, 'ENTER: unwrapped, the home ledger takes a row');
    const w = wrapFor(fx);
    const denied = append(w, home);
    assert.notStrictEqual(denied.code, 0);
    assert.match(denied.err, /Operation not permitted/);
    assert.strictEqual(fs.readFileSync(home, 'utf8'), 'row\n');
    const open = append(w, seat);
    assert.strictEqual(open.code, 0, open.err);
    assert.strictEqual(fs.readFileSync(seat, 'utf8'), 'row\n');
    const rotated = under(w, ['/bin/mv', seat, `${seat}.1`]);
    assert.strictEqual(rotated.code, 0, rotated.err);
    assert.strictEqual(fs.readFileSync(`${seat}.1`, 'utf8'), 'row\n');
  } finally { fs.rmSync(fx.home, { recursive: true, force: true }); }
});

async function monitorRun(fx, command, extraEnv) {
  const sock = path.join(fx.home, 'a.sock');
  fs.mkdirSync(path.join(fx.registry, 'run', 'a'), { recursive: true });
  fs.writeFileSync(path.join(fx.registry, 'run', 'a', 'agent.json'), JSON.stringify({ socket: sock }));
  const frames = [];
  let resolveDone;
  let rejectDone;
  const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => { buf += d; });
    c.on('end', () => {
      const f = JSON.parse(buf);
      frames.push(f);
      if (/^\[[^\]]*\] target /.test(f.body)) resolveDone();
    });
  });
  await new Promise((resolve) => server.listen(sock, resolve));
  const deadline = setTimeout(() => rejectDone(new Error(`no "target …" frame within 20 s; frames so far: ${JSON.stringify(frames.map((f) => f.body))}`)), 20000);
  try {
    const env = { ...process.env, CLODEX_HOME: fx.registry, CLODEX_SEAT: 'a', CLODEX_AGENT_CRED: 'sekrit', CLODEX_CLIENT_TOKEN: TOKEN, AWS_SECRET_ACCESS_KEY: 'HOST-AWS-KEY', ...extraEnv };
    const launcher = await spawnText(process.execPath, [MONITOR], { input: JSON.stringify({ action: 'start', agent: 'a', command, timeout_ms: 20000 }), env, timeout: 20000 });
    assert.strictEqual(launcher.status, 0, `ENTER: the launcher must start the watcher: ${launcher.stderr}`);
    await done;
    return frames;
  } finally {
    clearTimeout(deadline);
    server.close();
  }
}

const monitorCommand = (fx) => `cat ${fx.cred}; echo wrap=\${CLODEX_SEAT_WRAP:-unset} aws=\${AWS_SECRET_ACCESS_KEY:-unset} token=\${CLODEX_CLIENT_TOKEN:-unset} cred=\${CLODEX_AGENT_CRED:-unset}; cat ${path.join(fx.home, 'plain.txt')}`;

test('clodex-monitor: a sandboxed seat\'s command cannot read the listed file, sees neither the wrapper nor the denied variables, and the watcher still signs its frames', darwinOnly, async () => {
  const fx = fakeHome();
  try {
    const frames = await monitorRun(fx, monitorCommand(fx), { [SEAT_WRAP_ENV]: JSON.stringify(wrapFor(fx)) });
    const bodies = frames.map((f) => f.body).join('\n');
    assert.strictEqual(bodies.includes(SECRET), false, bodies);
    assert.deepStrictEqual([...new Set(frames.map((f) => f.cred))], ['sekrit'], 'the watcher read its cred file outside the wrapper');
    if (NESTED) {
      assert.match(bodies, /target exited \(code 71\)/, `inside a sandbox the wrapped command fails closed:\n${bodies}`);
      assert.match(bodies, SANDBOX_APPLY_RE);
      assert.strictEqual(bodies.includes('PLAIN-OK'), false, bodies);
      return;
    }
    assert.ok(bodies.includes('PLAIN-OK'), `ENTER: the command ran and its output reached the socket:\n${bodies}`);
    assert.match(bodies, /wrap=unset aws=unset token=unset cred=unset/);
    assert.match(bodies, /target exited \(code 0\)/);
  } finally { fs.rmSync(fx.home, { recursive: true, force: true }); }
});

test('clodex-monitor: the same command from an unsandboxed seat reads the file and the client token', darwinOnly, async () => {
  const fx = fakeHome();
  try {
    const frames = await monitorRun(fx, monitorCommand(fx), {});
    const bodies = frames.map((f) => f.body).join('\n');
    assert.ok(bodies.includes(SECRET), bodies);
    assert.match(bodies, new RegExp(`wrap=unset aws=HOST-AWS-KEY token=${TOKEN} cred=unset`));
  } finally { fs.rmSync(fx.home, { recursive: true, force: true }); }
});

const STUB_SEEN = (fx, file) => [
  "'use strict';",
  "const fs = require('fs');",
  'let cred;',
  `try { cred = fs.readFileSync(${JSON.stringify(fx.cred)}, 'utf8').trim(); } catch (e) { cred = 'ERR:' + e.code; }`,
  `fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify({ cred, wrap: process.env.CLODEX_SEAT_WRAP || null, aws: process.env.AWS_SECRET_ACCESS_KEY || null, token: process.env.CLODEX_CLIENT_TOKEN || null }));`,
];

function writeStubRunner(root, fx) {
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'run-tests.js'), [...STUB_SEEN(fx, path.join(root, 'stub-saw.json')), "console.log('TOTALS: 1 pass, 0 fail, 1 tests');"].join('\n'));
}

function writeStubBin(root, fx) {
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'clodex-run-tests.js'), [...STUB_SEEN(fx, path.join(root, 'stub-reexec.json')), 'process.exit(0);'].join('\n'));
}

async function runTestsRun(root, fx, extraEnv) {
  const env = { ...process.env, HOME: fx.home, CLODEX_HOME: fx.registry, CLODEX_CLIENT_TOKEN: TOKEN, AWS_SECRET_ACCESS_KEY: 'HOST-AWS-KEY', ...extraEnv };
  delete env.CLODEX_RUN_TESTS_REEXEC;
  delete env.CLODEX_SEAT;
  const res = await spawnText(process.execPath, [RUN_TESTS], { cwd: root, input: '{}', timeout: 60000, env });
  const lines = String(res.stderr || '').split('\n').filter((l) => l.trim());
  const read = (name) => { const p = path.join(root, name); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null; };
  return { status: res.status, digest: lines[lines.length - 1] || '', saw: read('stub-saw.json'), reexec: read('stub-reexec.json') };
}

const seenDenied = { cred: 'ERR:EPERM', wrap: null, aws: null, token: null };
const seenOpen = { cred: SECRET, wrap: null, aws: 'HOST-AWS-KEY', token: TOKEN };

test('clodex-run-tests: a sandboxed seat\'s runner cannot read the listed file and sees neither the wrapper nor the denied variables', darwinOnly, async () => {
  const fx = fakeHome();
  const root = fs.realpathSync(mkTmpRoot('t3148-tree-'));
  try {
    writeStubRunner(root, fx);
    const r = await runTestsRun(root, fx, { [SEAT_WRAP_ENV]: JSON.stringify(wrapFor(fx)) });
    if (NESTED) {
      assert.deepStrictEqual([r.saw, SANDBOX_APPLY_RE.test(r.digest)], [null, true], `inside a sandbox the wrapped runner never starts: ${r.digest}`);
      return;
    }
    assert.ok(r.saw, `ENTER: the runner ran: ${r.digest}`);
    assert.match(r.digest, /1\/1 green/);
    assert.deepStrictEqual(r.saw, seenDenied);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(fx.home, { recursive: true, force: true });
  }
});

test('clodex-run-tests: the same runner from an unsandboxed seat reads the file and the client token', darwinOnly, async () => {
  const fx = fakeHome();
  const root = fs.realpathSync(mkTmpRoot('t3148-tree-'));
  try {
    writeStubRunner(root, fx);
    const r = await runTestsRun(root, fx, {});
    assert.ok(r.saw, `ENTER: the runner ran: ${r.digest}`);
    assert.deepStrictEqual(r.saw, seenOpen);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(fx.home, { recursive: true, force: true });
  }
});

test('clodex-run-tests: the tree\'s own differing scripts/clodex-run-tests.js is re-executed under the wrapper for a sandboxed seat, open for an unsandboxed one', darwinOnly, async () => {
  const fx = fakeHome();
  const root = fs.realpathSync(mkTmpRoot('t3148-tree-'));
  try {
    writeStubRunner(root, fx);
    writeStubBin(root, fx);
    const open = await runTestsRun(root, fx, {});
    assert.deepStrictEqual([open.status, open.saw, open.reexec], [0, null, seenOpen], `ENTER: the tree's bin ran instead of the runner: ${open.digest}`);
    fs.rmSync(path.join(root, 'stub-reexec.json'));
    const wrapped = await runTestsRun(root, fx, { [SEAT_WRAP_ENV]: JSON.stringify(wrapFor(fx)) });
    if (NESTED) {
      assert.deepStrictEqual([wrapped.reexec, wrapped.status], [null, 71], `inside a sandbox the wrapped re-exec never starts: ${wrapped.digest}`);
      return;
    }
    assert.deepStrictEqual([wrapped.status, wrapped.saw, wrapped.reexec], [0, null, seenDenied]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(fx.home, { recursive: true, force: true });
  }
});

test('the stock clodex-monitor and clodex-run-tests defs declare runsSeatCode; the validator takes only a boolean', () => {
  for (const f of DEFS) {
    const def = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.strictEqual(def.runsSeatCode, true, path.basename(f));
    assert.deepStrictEqual(validateExecDef(def, path.basename(f, '.json')), { ok: true });
  }
  const base = { argv: ['/usr/bin/true'], schema: { type: 'object', properties: {} } };
  assert.deepStrictEqual(validateExecDef({ ...base, runsSeatCode: false }), { ok: true });
  assert.deepStrictEqual(validateExecDef({ ...base, runsSeatCode: 'true' }), { ok: false, error: 'runsSeatCode: must be a boolean' });
});

function mkManager({ protectCredentials = null } = {}) {
  const { createSessionManager } = require('../session-manager');
  const { pathFor, runDirFor } = require('../clodex-paths');
  const { isFilenameToken, parseAndValidate } = require('../exec-schema');
  const root = mkTmpRoot('t3148-mgr-');
  const spawns = [];
  const quiet = { info() {}, warn() {}, error() {}, debug() {} };
  const execDir = path.join(root, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  const schema = { type: 'object', properties: {} };
  fs.writeFileSync(path.join(execDir, 'plain.json'), JSON.stringify({ argv: ['/usr/bin/true'], description: 'd', schema }));
  fs.writeFileSync(path.join(execDir, 'seatcode.json'), JSON.stringify({ argv: ['/usr/bin/true'], description: 'd', schema, runsSeatCode: true }));
  const os = tmpHomeOs();
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    fs, path, pathFor, runDirFor, isFilenameToken, parseAndValidate,
    PENDING_DIR: path.join(root, 'pending'),
    MSG_DIR: path.join(root, 'messages'),
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    WIRE_SHADOW: true,
    getPersistence: () => ({
      list: () => [], get: () => ({ execCommands: ['plain', 'seatcode'], ...(protectCredentials ? { protectCredentials } : {}) }), upsert: () => {}, remove: () => {},
      setSessionId: () => {}, setStripLevel: () => {}, setLabel: () => {},
    }),
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getEnvScopes: () => ({ all: () => ({ global: {}, workspaces: {} }) }),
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
    pty: { spawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, pid: 999, kill() {} }) },
    childProcess: { spawn: (cmd, args, opts) => { spawns.push({ argv: [cmd, ...args], env: opts.env }); throw new Error('stop'); } },
    os,
    stripLevelOf: () => 0,
    notifyOS: () => {},
    log: quiet,
  });
  const m = new SessionManager();
  m._sendToSession = () => {};
  m._broadcast = () => {};
  m._injectText = () => {};
  return { m, spawns, root, home: os.homedir() };
}

const EXEC_ENV_NAMES = ['CLODEX_HOME', 'CLODEX_SEAT', 'CLODEX_NODE', 'CLODEX_CTL', 'CLODEX_TEAM', 'CLODEX_TEAM_ROOT', 'CLODEX_SUITE_TEST_ROOTS', 'CLODEX_CLIENT_TOKEN', 'CLODEX_AGENT_CRED'];
const expectNames = () => [...new Set([...Object.keys(withoutHostCredentials(process.env)), ...EXEC_ENV_NAMES])].sort();

async function execSpawn(m, spawns, cmd) {
  const before = spawns.length;
  m._handleExecIntent({ name: 's', agentType: 'claude', workspaceId: 'ws', cwd: '/tmp' }, cmd, '{}');
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(spawns.length, before + 1, `ENTER: the dispatcher reached spawn for ${cmd}`);
  const s = spawns[spawns.length - 1];
  return { argv: s.argv, names: Object.keys(s.env).sort(), env: s.env };
}

test('exec dispatch: a def without runsSeatCode spawns the argv and env names it has today, sandboxed seat or not; a declaring def called by an unsandboxed seat is unchanged too', async () => {
  const sandboxed = mkManager({ protectCredentials: ['~/.aws'] });
  const open = mkManager();
  try {
    const plainSandboxed = await execSpawn(sandboxed.m, sandboxed.spawns, 'plain');
    assert.deepStrictEqual([plainSandboxed.argv, plainSandboxed.names], [['/usr/bin/true'], expectNames()]);
    const seatOpen = await execSpawn(open.m, open.spawns, 'seatcode');
    assert.deepStrictEqual([seatOpen.argv, seatOpen.names], [['/usr/bin/true'], expectNames()]);
  } finally {
    fs.rmSync(sandboxed.root, { recursive: true, force: true });
    fs.rmSync(open.root, { recursive: true, force: true });
  }
});

test('exec dispatch: a declaring def called by a sandboxed seat gets CLODEX_SEAT_WRAP built from the seat\'s registry and the injected home', darwinOnly, async () => {
  const sandboxed = mkManager({ protectCredentials: ['~/.aws'] });
  try {
    const seatSandboxed = await execSpawn(sandboxed.m, sandboxed.spawns, 'seatcode');
    assert.deepStrictEqual([seatSandboxed.argv, seatSandboxed.names], [['/usr/bin/true'], [...expectNames(), 'CLODEX_SEAT_WRAP'].sort()]);
    const wrap = JSON.parse(seatSandboxed.env.CLODEX_SEAT_WRAP);
    assert.deepStrictEqual([wrap.argv.slice(0, 2), wrap.env], [[SANDBOX_EXEC, '-p'], ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'CLODEX_CLIENT_TOKEN', 'CLODEX_AGENT_CRED']]);
    assert.ok(wrap.argv[2].includes(`(subpath "${path.join(sandboxed.root, 'library')}")`), 'the profile is built from the seat\'s registry');
    assert.ok(wrap.argv[2].includes(`(literal "${path.join(sandboxed.home, '.aws')}")`), 'the listed path is expanded against the injected home');
  } finally {
    fs.rmSync(sandboxed.root, { recursive: true, force: true });
    fs.rmSync(sandboxed.home, { recursive: true, force: true });
  }
});
