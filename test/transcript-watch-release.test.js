'use strict';

const { test, after, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { intentEnabled } = require('../intent-catalog');
const { pathFor, runDirFor } = require('../clodex-paths');
const { createSessionManager } = require('../session-manager');
const { registerIpcHandlers } = require('../ipc-handlers');
const { initStores } = require('../stores');
const { CHANGE_DEBOUNCE_MS, createTranscriptSpikeReader } = require('../transcript-spike');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { processStubs } = require('./lib/process-stubs');

after(() => setImmediate(() => process.exit(0)));

const log = { info() {}, warn() {}, error() {}, debug() {} };
const line = (text) => `${JSON.stringify({ type: 'user', uuid: text, message: { role: 'user', content: text } })}\n`;

function mkHost(t) {
  const root = mkTmpRoot('clodex-twatch-');
  const cliDir = path.join(root, 'cli');
  fs.mkdirSync(cliDir);
  const realCli = fs.realpathSync(cliDir);
  const { persistence } = initStores(path.join(root, 'ud'), { registryDir: path.join(root, 'reg') });

  const open = [];
  const realWatch = fs.watch;
  const watchMock = mock.method(fs, 'watch', (p, ...rest) => {
    if (path.dirname(String(p)) !== realCli) return realWatch.call(fs, p, ...rest);
    const w = { file: path.basename(p), close() { const i = open.indexOf(w); if (i >= 0) open.splice(i, 1); }, on() {} };
    open.push(w);
    return w;
  });
  t.after(() => watchMock.mock.restore());

  const stubs = processStubs();
  const exits = new Map();
  const sessionIdCbs = new Map();
  let nextPid = 4000;
  let spawning = null;
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    MSG_DIR: path.join(root, 'messages'),
    PENDING_DIR: path.join(root, 'pending'),
    hasActivePending: require('../pending-store').hasActivePending,
    drainPending: require('../pending-store').drainPending,
    fs, path, os: tmpHomeOs(),
    pathFor, runDirFor,
    killPid: stubs.killPid,
    childProcess: stubs.childProcess,
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    setupClaudeHook: (n) => {
      fs.mkdirSync(runDirFor(root, n), { recursive: true });
      return path.join(root, 'settings.json');
    },
    bakePrompt: (_r, _n, realIpc) => realIpc,
    promptCacheDir: () => path.join(root, 'cache'),
    readCache: () => null,
    buildIpcPrompt: () => 'IPC\n',
    mergeClaudeSystemPrompt: (extraArgs, ipcPrompt) => ({ cleaned: [...extraArgs], append: ipcPrompt }),
    readAppendBodies: () => [],
    resolveSystemPromptFile: () => null,
    pluginGrammarLines: () => [], intentEnabled,
    resolveTeam: () => null,
    formatTeamBlock: () => '',
    matchSeatRole: () => null,
    getAgentLibrary: () => ({ list: () => [] }),
    unionEnabled: () => [],
    writeAgentPlugin: () => null,
    effectiveInjectedAgents: () => [],
    deliverSkills: () => null, skillDeliveryProviders: () => ['claude', 'codex'],
    effectiveInjectedSkills: () => [],
    getPersistence: () => persistence,
    getUiSettings: () => ({ get: () => ({}) }),
    getEnvScopes: () => ({ all: () => ({ global: {}, workspaces: {} }) }),
    getUserDataPath: () => root,
    getRemoteServer: () => null,
    memoryStore: { list: () => [] },
    composeDigest: () => null,
    resolveProxyBase: () => null,
    resolveProxyAgentId: ({ name }) => `clodex-${name}-rt`,
    normalizeProxyBase: (v) => v,
    lastTranscriptWrite: () => null,
    registry: { register: () => {}, unregister: () => {} },
    Transport: class {
      static async isSocketLive() { return false; }
      async start() {}
      stop() {}
    },
    JsonlWatcher: class {
      constructor(name, _onText, onSessionId) { sessionIdCbs.set(name, onSessionId); }
      start() {}
      stop() {}
    },
    pty: {
      spawn: () => {
        const seat = spawning;
        nextPid += 1;
        return {
          pid: nextPid,
          onData() {},
          onExit(fn) { exits.set(seat, fn); },
          kill() { exits.get(seat)({ exitCode: 0, signal: 15 }); },
          write() {}, resize() {},
        };
      },
    },
    spawnStreamSeat: (opts) => {
      const seat = spawning;
      exits.set(seat, ({ exitCode, signal }) => opts.onClose(exitCode, signal));
      return {
        pid: 7001, startedAt: 1, startTime: 1, stderrTail: '', send: () => Promise.resolve(), close() {},
        kill() { opts.onClose(0, 'SIGTERM'); },
      };
    },
    notifyOS: () => {},
    collectSystemDiagnostics: () => ({}),
    whichBin: () => null,
    diagWarning: () => '',
    diagSummary: () => '',
    cleanupClaudeHook: () => {},
    cleanupCodexHook: () => {},
    cleanupSkills: () => {},
    cleanupAgentPlugin: () => {},
    log,
    DEFAULT_WORKSPACE_ID: 'default',
  });
  const m = new SessionManager();
  const atExitSend = [];
  m._sendToSession = (name, channel) => { if (channel === 'session-exit') atExitSend.push(`${name}:${open.length}`); };
  m._broadcast = () => {};

  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log, REGISTRY_DIR: root, manager: m,
  });
  const pull = (name) => handlers.get('transcript:pull')(null, name);

  const link = (name, file) => {
    const target = path.join(cliDir, file);
    fs.writeFileSync(target, line(file));
    const at = pathFor(root, name, 'transcript');
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.rmSync(at, { force: true });
    fs.symlinkSync(target, at);
  };
  const spawn = async (name, io = 'pty', resumeId = null) => {
    spawning = name;
    await m.create(name, 'claude', os.tmpdir(), [], resumeId, 'ws', null, false, null, [], [], [], [], [], null, [], [], null, null, false, false, null, null, null, io);
    const s = m.sessions.get(name);
    const quiet = () => { clearTimeout(s._bootDrainTimer); clearTimeout(s._streamInitWatchdog); try { s.ctxWatcher && s.ctxWatcher.close(); } catch {} };
    quiet();
    t.after(quiet);
    return s;
  };
  const rotate = (name, sid) => { link(name, `${sid}.jsonl`); sessionIdCbs.get(name)(sid); };
  return { m, persistence, pull, spawn, link, rotate, atExitSend, fire: (n, ev) => exits.get(n)(ev), files: () => open.map((w) => w.file).sort() };
}

const END_ROWS = [
  { name: 'exit-clean', io: 'pty', end: (h, n) => h.fire(n, { exitCode: 0 }) },
  { name: 'exit-crash', io: 'pty', end: (h, n) => h.fire(n, { exitCode: 1, signal: 9 }) },
  { name: 'exit-stream', io: 'stream', end: (h, n) => h.fire(n, { exitCode: 0 }) },
  { name: 'archive-pty', io: 'pty', end: (h, n) => h.m.archive(n) },
  { name: 'archive-stream', io: 'stream', end: (h, n) => h.m.archive(n) },
  { name: 'delete-pty', io: 'pty', end: (h, n) => h.m.kill(n) },
  { name: 'delete-stream', io: 'stream', end: (h, n) => h.m.kill(n) },
  { name: 'replace-respawn', io: 'pty', end: async (h, n) => { await h.m.kill(n, { respawn: true }); await h.spawn(n); } },
  { name: 'replace-rework', io: 'pty', end: async (h, n) => { await h.m.kill(n); await h.spawn(n); } },
  { name: 'move-away', io: 'pty', end: (h, n) => { h.m.sessions.get(n)._moving = true; h.fire(n, { exitCode: 0, signal: 15 }); } },
];

test('_cleanupSeat closes the transcript watch on every way a session ends, after session-exit is sent', async (t) => {
  const h = mkHost(t);
  for (const row of END_ROWS) {
    await h.spawn(row.name, row.io);
    h.link(row.name, `${row.name}.jsonl`);
    assert.strictEqual(h.pull(row.name).ok, true, `ENTER: ${row.name} pulled`);
  }
  assert.strictEqual(h.files().length, 10, 'ENTER: one watch per pulled session');
  let left = 10;
  for (const row of END_ROWS) {
    await row.end(h, row.name);
    assert.strictEqual(h.files().includes(`${row.name}.jsonl`), false, `${row.name} left its watch open`);
    assert.strictEqual(h.atExitSend.at(-1), `${row.name}:${left}`, `${row.name}: session-exit goes out before the release`);
    left -= 1;
  }
  assert.deepStrictEqual(h.files(), []);
});

test('a clear that rotates the transcript moves the watch to the new file with no pull', async (t) => {
  const h = mkHost(t);
  await h.spawn('clr');
  h.rotate('clr', 'sid-old');
  assert.deepStrictEqual(h.files(), [], 'a session nobody pulled opens no watch');
  h.pull('clr');
  assert.deepStrictEqual(h.files(), ['sid-old.jsonl'], 'ENTER: the old file is watched');
  h.rotate('clr', 'sid-new');
  assert.deepStrictEqual(h.files(), ['sid-new.jsonl']);
  assert.deepStrictEqual(h.pull('clr').records.map((r) => r.text), ['sid-new.jsonl']);
  assert.deepStrictEqual(h.files(), ['sid-new.jsonl']);
});

test('a resumed session opens exactly one watch, on its next pull', async (t) => {
  const h = mkHost(t);
  await h.spawn('res');
  h.link('res', 'sid-res.jsonl');
  h.pull('res');
  await h.m.archive('res');
  assert.deepStrictEqual(h.files(), []);
  await h.spawn('res', 'pty', 'sid-res');
  assert.deepStrictEqual(h.files(), []);
  assert.strictEqual(h.pull('res').ok, true);
  assert.deepStrictEqual(h.files(), ['sid-res.jsonl']);
  h.pull('res');
  assert.deepStrictEqual(h.files(), ['sid-res.jsonl']);
});

function repointRig(t) {
  const root = mkTmpRoot('clodex-twatch-');
  const at = path.join(root, 'transcript.jsonl');
  const point = (file, create = true) => {
    if (create) fs.writeFileSync(path.join(root, file), line(file));
    fs.rmSync(at, { force: true });
    fs.symlinkSync(path.join(root, file), at);
  };
  const open = [];
  const watch = (p) => { const w = { file: path.basename(p), close() { open.splice(open.indexOf(w), 1); }, on() {} }; open.push(w); return w; };
  const timers = new Map();
  let seq = 0;
  const changes = [];
  const warned = [];
  const reader = createTranscriptSpikeReader({
    linkPathFor: () => at, watch, onChange: (n) => changes.push(n),
    setTimer: (fn, ms) => { seq += 1; timers.set(seq, { fn, ms }); return seq; },
    clearTimer: (id) => timers.delete(id),
    log: { warn: (_c, text) => warned.push(text) },
  });
  t.after(() => reader.dispose());
  const flush = () => { for (const [id, x] of [...timers]) { timers.delete(id); x.fn(); } };
  return { reader, point, open, timers, changes, warned, flush };
}

test('repoint announces the new file once, and an unmoved link changes nothing', (t) => {
  const r = repointRig(t);
  r.point('a.jsonl');
  r.reader.pull('s');
  const first = r.open[0];
  r.reader.repoint('s');
  assert.strictEqual(r.open[0], first);
  assert.strictEqual(r.timers.size, 0);
  r.point('b.jsonl');
  r.reader.repoint('s');
  assert.deepStrictEqual(r.open.map((w) => w.file), ['b.jsonl']);
  assert.deepStrictEqual([...r.timers.values()].map((x) => x.ms), [CHANGE_DEBOUNCE_MS]);
  r.flush();
  assert.deepStrictEqual(r.changes, ['s']);
});

test('repoint onto a file not written yet closes the old watch without logging a failure', (t) => {
  const r = repointRig(t);
  r.point('a.jsonl');
  r.reader.pull('s');
  assert.strictEqual(r.open.length, 1, 'ENTER: watching');
  r.point('later.jsonl', false);
  r.reader.repoint('s');
  assert.deepStrictEqual(r.open, []);
  assert.deepStrictEqual(r.warned, []);
});
