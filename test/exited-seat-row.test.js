'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { intentEnabled } = require('../intent-catalog');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const osReal = require('node:os');
const { pathFor: pathForReal, runDirFor: runDirForReal } = require('../clodex-paths');
const { createSessionManager } = require('../session-manager');
const { initStores } = require('../stores');
const { registerIpcHandlers } = require('../ipc-handlers');
const { restoreSessionsForWorkspace } = require('../session-restore');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');


const STORE_ROOT = mkTmpRoot('clodex-exited-store-');
const { persistence } = initStores(pathReal.join(STORE_ROOT, 'ud'), { registryDir: pathReal.join(STORE_ROOT, 'reg') });

function mkProbe() {
  const dataFns = [];
  const broadcast = [];
  const logged = [];
  const io = { stderr: '' };
  const root = mkTmpRoot('clodex-exited-');
  const sent = [];
  let onExit = null;
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    MSG_DIR: pathReal.join(root, 'messages'),
    PENDING_DIR: pathReal.join(root, 'pending'),
    hasActivePending: require('../pending-store').hasActivePending,
    drainPending: require('../pending-store').drainPending,
    fs: fsReal, path: pathReal, os: tmpHomeOs(),
    pathFor: pathForReal, runDirFor: runDirForReal,
    ensureDir: (d) => fsReal.mkdirSync(d, { recursive: true }),
    setupClaudeHook: (n) => {
      fsReal.mkdirSync(runDirForReal(root, n), { recursive: true });
      return pathReal.join(root, 'settings.json');
    },
    bakePrompt: (_r, _n, realIpc) => realIpc,
    promptCacheDir: () => pathReal.join(root, 'cache'),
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
    JsonlWatcher: class { start() {} stop() {} },
    pty: {
      spawn: () => ({
        pid: 4242,
        onData(fn) { dataFns.push(fn); },
        onExit(fn) { onExit = fn; },
        kill() {},
        write() {}, resize() {},
      }),
    },
    spawnStreamSeat: (opts) => {
      onExit = ({ exitCode, signal }) => opts.onClose(exitCode, signal);
      return { pid: 7001, startedAt: 1, startTime: 1, get stderrTail() { return io.stderr; }, send: () => Promise.resolve(), close() {}, kill() {} };
    },
    notifyOS: () => {},
    killPid: () => {},
    childProcess: { execFile: (_c, _a, _o, cb) => cb(null, '', '') },
    collectSystemDiagnostics: () => ({}),
    whichBin: () => null,
    diagWarning: () => '',
    diagSummary: () => '',
    cleanupClaudeHook: () => {},
    cleanupCodexHook: () => {},
    cleanupSkills: () => {},
    cleanupAgentPlugin: () => {},
    log: { info: (...a) => logged.push(a.join(' ')), warn() {}, error() {}, debug() {} },
    DEFAULT_WORKSPACE_ID: 'default',
  });
  const m = new SessionManager();
  m._sendToSession = (...args) => sent.push(args);
  m._broadcast = (...args) => broadcast.push(args);
  const spawn = async (name, type = 'claude', io = 'pty') => {
    await m.create(name, type, osReal.tmpdir(), [], null, 'ws', null, false, null, [], [], [], [], [], null, [], [], null, null, false, false, null, null, null, io);
    const s = m.sessions.get(name);
    try { if (s.sentinel) s.sentinel.stop(); } catch {}
    try { if (s.watcher) s.watcher.stop(); } catch {}
    try { if (s.ctxWatcher) s.ctxWatcher.close(); } catch {}
    clearTimeout(s._bootDrainTimer);
    clearTimeout(s._streamInitWatchdog);
    return s;
  };
  return {
    m, persistence, spawn, sent, broadcast, logged, io, fire: (payload) => onExit(payload),
    output: (data) => { for (const fn of dataFns) fn(data); },
  };
}

for (const [flag, ended] of [
  [null, ['shadowed']], ['_userKilled', ['shadowed']], ['_archived', ['shadowed']],
  ['_shuttingDown', []], ['_moving', []], ['_respawning', []],
]) {
  test(`onProcExit: the login shadow record ${ended.length ? 'ends with the seat' : 'stays open'} (${flag || 'a plain exit'})`, async () => {
    const p = mkProbe();
    const ends = [];
    p.m._accountShadow = { end: (name) => ends.push(name), observe() {} };
    const s = await p.spawn('shadowed');
    if (flag) s[flag] = true;
    p.fire({ exitCode: 0 });
    assert.strictEqual(p.m.sessions.has('shadowed'), false, 'ENTER: the exit ran');
    assert.deepStrictEqual(ends, ended);
  });
}

const EXIT_ROWS = [
  { what: 'agent pty exit 0', type: 'claude', io: 'pty', flag: null, exit: { exitCode: 0 }, kept: true, stamp: { exitCode: 0 } },
  { what: 'agent pty exit 1', type: 'claude', io: 'pty', flag: null, exit: { exitCode: 1 }, kept: true, stamp: { exitCode: 1 } },
  { what: 'agent pty signal', type: 'claude', io: 'pty', flag: null, exit: { exitCode: 0, signal: 9 }, kept: true, stamp: { exitCode: 0, exitSignal: 9 } },
  { what: 'agent stream exit 0', type: 'claude', io: 'stream', flag: null, exit: { exitCode: 0 }, kept: true, stamp: { exitCode: 0 } },
  { what: 'bash exit 0', type: 'bash', io: 'pty', flag: null, exit: { exitCode: 0 }, kept: false, stamp: null },
  { what: 'agent archived exit', type: 'claude', io: 'pty', flag: '_archived', exit: { exitCode: 0, signal: 15 }, kept: true, stamp: null },
  { what: 'agent user-killed exit', type: 'claude', io: 'pty', flag: '_userKilled', exit: { exitCode: 0, signal: 15 }, kept: true, stamp: null },
];

for (const row of EXIT_ROWS) {
  test(`onProcExit: ${row.what} → ${row.stamp ? 'exitedAt stamped' : row.kept ? 'record untouched' : 'record dropped'}`, async () => {
    const { persistence, spawn, fire } = mkProbe();
    const name = `seat-${EXIT_ROWS.indexOf(row)}`;
    const s = await spawn(name, row.type, row.io);
    assert.ok(persistence.get(name), 'ENTER: create() persisted the record');
    if (row.flag) s[row.flag] = true;
    const before = Date.now();
    fire(row.exit);
    const rec = persistence.get(name);
    if (!row.kept) { assert.strictEqual(rec, null); return; }
    assert.ok(rec, 'the agent record survives its exit');
    if (!row.stamp) {
      assert.deepStrictEqual(
        [rec.exitedAt, rec.exitCode, rec.exitSignal], [undefined, undefined, undefined]);
      return;
    }
    assert.ok(rec.exitedAt >= before, `exitedAt stamped, got ${rec.exitedAt}`);
    assert.strictEqual(rec.exitCode, row.stamp.exitCode);
    assert.strictEqual(rec.exitSignal, row.stamp.exitSignal);
  });
}

test('session:retrySpawn clears exitedAt/exitCode/exitSignal on the record it resumes', async () => {
  const { m, persistence, spawn, fire } = mkProbe();
  await spawn('retry-seat');
  fire({ exitCode: 0, signal: 9 });
  assert.ok(persistence.get('retry-seat').exitedAt, 'ENTER: the exit stamped the record');
  assert.ok(!m.sessions.has('retry-seat'), 'ENTER: the seat is gone from the live map');
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: () => {},
    log: { info() {}, warn() {}, error() {}, debug() {} },
    manager: m,
    persistence,
    workspaceOfSender: () => 'ws',
  });
  const res = await handlers.get('session:retrySpawn')({}, 'retry-seat');
  assert.strictEqual(res.ok, true, res.error);
  const s = m.sessions.get('retry-seat');
  try { if (s.sentinel) s.sentinel.stop(); } catch {}
  clearTimeout(s._bootDrainTimer);
  const rec = persistence.get('retry-seat');
  assert.deepStrictEqual(
    ['exitedAt' in rec, 'exitCode' in rec, 'exitSignal' in rec], [false, false, false]);
});

test('restore draws an exitedAt record as an exited row and spawns nothing', async () => {
  let created = 0;
  const saved = [{ name: 'cx', type: 'codex', cwd: '/w/c', sessionId: 'sid', exitedAt: 5, exitCode: 0, createdAt: 1 }];
  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws',
    persistence: { listForWorkspace: () => saved },
    manager: { sessions: new Map(), teamNameFor: () => 'T', create: async () => { created += 1; } },
    proxyPoller: { snapshot: () => null },
    maybeCompactBeforeResume: async () => {},
    readCtxFor: () => ({}),
    log: { info() {}, warn() {}, error() {}, debug() {} },
  });
  assert.strictEqual(created, 0);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].exited, true);
  assert.deepStrictEqual([out[0].exitedAt, out[0].exitCode, out[0].exitSignal, out[0].team], [5, 0, null, 'T']);
});

const rendererSrc = fsReal.readFileSync(pathReal.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
const { classifySender } = require('../renderer/lib/sender-class');

function slice(startMarker, endMarker) {
  const start = rendererSrc.indexOf(startMarker);
  assert.ok(start >= 0, `ENTER: ${startMarker} not found in the shipped renderer`);
  const end = rendererSrc.indexOf(endMarker, start);
  assert.ok(end > start, `ENTER: end of ${startMarker} not found`);
  return rendererSrc.slice(start, end + endMarker.length);
}
const fnSrc = (name) => slice(`function ${name}(`, '\n}\n');

function mkRenderer({ api = {}, confirmAnswer = true, drawArchived = false } = {}) {
  const rows = [];
  const calls = [];
  const rec = (what) => (...a) => { calls.push([what, ...a]); };
  const mkNode = () => {
    const node = {
      className: '', dataset: {}, innerHTML: '', listeners: {},
      closeBtn: { listeners: {}, addEventListener(t, f) { this.listeners[t] = f; } },
      addEventListener(t, f) { node.listeners[t] = f; },
      querySelector(sel) { return sel === '.session-close' ? node.closeBtn : null; },
      remove() { const i = rows.indexOf(node); if (i >= 0) rows.splice(i, 1); },
    };
    return node;
  };
  const env = {
    document: { createElement: () => mkNode(), body: { classList: { add() {} } } },
    window: { api: { ...api, onSessionExit: (cb) => { env.exitHandler = cb; }, onSessionMovedIn: (cb) => { env.movedInHandler = cb; } } },
    CSS: { escape: (s) => s },
    sessionList: {
      querySelector(sel) {
        const m = /data-name="([^"]*)"/.exec(sel);
        return (m && rows.find((r) => r.dataset.name === m[1])) || null;
      },
    },
    sessions: new Map(),
    sidebarMeta: new Map(),
    streamSeatNames: new Set(),
    archivingSessions: new Map(),
    movingFailed: new Map(),
    restartFailed: new Map(),
    seatViewMemory: new Map(),
    respawnSnapshots: new Map(),
    activeSession: null,
    respawnFocus: new Map(),
    dialogOverlay: { classList: { contains: () => true } },
    isToolInstallSession: () => false,
    removeSession: (name) => { calls.push(['removeSession', name]); env.sessions.delete(name); const i = rows.findIndex((r) => r.dataset.name === name); if (i >= 0) rows.splice(i, 1); },
    insertLocalSessionRow: (item) => rows.push(item),
    esc: (s) => String(s),
    typeGlyph: () => 'C',
    classifySender,
    confirm: (msg) => { calls.push(['confirm', msg]); return confirmAnswer; },
    forgetConfirmText: require('../renderer/lib/format').forgetConfirmText,
    asleepLabel: require('../renderer/lib/format').asleepLabel,
    alert: rec('alert'),
    showToast: rec('showToast'),
    markSeatIo: rec('markSeatIo'),
    markSeatEffort: rec('markSeatEffort'),
    refreshSeatMcp: rec('refreshSeatMcp'),
    markSeatPosture: rec('markSeatPosture'),
    createTerminal: rec('createTerminal'),
    addSessionToSidebar: rec('addSessionToSidebar'),
    switchSession: rec('switchSession'),
    refreshSidebarView: rec('refreshSidebarView'),
    scheduleSidebarRelayout: rec('scheduleSidebarRelayout'),
    addArchivedSessionToSidebar: rec('addArchivedSessionToSidebar'),
    addFailedSessionToSidebar: (entry) => { calls.push(['addFailedSessionToSidebar', entry]); const node = mkNode(); node.className = 'session-item failed'; node.dataset.name = entry.name; rows.push(node); },
    mountRestoredSession: rec('mountRestoredSession'),
    initSidebarView: rec('initSidebarView'),
    paintEmptyState() {},
    switchToNewSession: rec('switchToNewSession'),
    rowPasses: () => true,
    fitSessionInBackground: rec('fitSessionInBackground'),
    applyCloneChip: rec('applyCloneChip'),
    applyTicketBadge: rec('applyTicketBadge'), ticketSteps: new Map(),
    refreshNewSessionToolGate() {},
    terminalWebglReady: Promise.resolve(),
  };
  const names = Object.keys(env).filter((k) => k !== 'exitHandler' && k !== 'movedInHandler');
  const body = [
    slice('const seatIoKind', ';\n'),
    slice('const RESTART_FAILED_TTL_MS', ';\n'),
    fnSrc('exitedLabel'), fnSrc('rowSnapshot'), fnSrc('archivedRowEntry'), fnSrc('failRowOrStash'),
    `async ${fnSrc('setArgsOrFailRow')}`, `async ${fnSrc('restartOrFailRow')}`, `async ${fnSrc('deleteSessionRow')}`, fnSrc('respawnSnapshotOf'), fnSrc('rebuildLiveRow'), fnSrc('exitedRowSnapshot'), fnSrc('addExitedSessionToSidebar'), `async ${fnSrc('forgetSavedEntry')}`,
    slice('window.api.onSessionExit((name, code, meta) => {', '\n});\n'),
    slice('window.api.onSessionMovedIn((entry) => {', '\n});\n'),
    `const reattach = ({ name, type, cwd, backend, noWire, ephemeral, io, background, clone }) => { switch ('reattach') { ${slice("    case 'reattach':", '      break;\n')} } };`,
    `const respawnFailed = ({ name, type, cwd, error }) => { switch ('respawnFailed') { ${slice("    case 'respawnFailed': {", '      break;\n    }\n')} } };`,
    `const retired = ({ name, disposition, cause, wakeOn }) => { switch ('retired') { ${slice("    case 'retired': {", '\n    }\n')} } };`,
    ...(drawArchived ? [fnSrc('addArchivedSessionToSidebar')] : []),
    `return { reattach, respawnFailed, retired, setArgsOrFailRow, restartOrFailRow, deleteSessionRow, restore: () => ${slice('(async function restoreSessions() {', '\n})();\n').trim().replace(/;$/, '')} };`,
  ].join('\n');
  const out = new Function(...names, body)(...names.map((n) => env[n]));
  const liveRow = (name, dataset) => {
    const node = { dataset: { name, ...dataset }, querySelector: (sel) => (sel === '.session-name' ? { textContent: name } : null) };
    rows.push(node);
    env.sessions.set(name, { name });
    return node;
  };
  return { env, rows, calls, liveRow, restore: out.restore, reattach: out.reattach, out };
}

const exitedLabelOf = (row) => (/<span class="session-exited-label">([^<]*)<\/span>/.exec(row.innerHTML) || [])[1];

test('an unexpected agent exit leaves an exited row reading "exited (code 0) — click to resume"', () => {
  const h = mkRenderer();
  h.liveRow('cx', { type: 'codex', cwd: '/w/c', team: 'T' });
  h.env.exitHandler('cx', 0, { expected: false, signal: null, agentType: 'codex', missingTool: null });
  assert.strictEqual(h.rows.length, 1);
  const row = h.rows[0];
  assert.strictEqual(row.className, 'session-item exited');
  assert.deepStrictEqual([row.dataset.name, row.dataset.type, row.dataset.cwd, row.dataset.team], ['cx', 'codex', '/w/c', 'T']);
  assert.strictEqual(exitedLabelOf(row), 'exited (code 0) — click to resume');
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'showToast'), [], 'exit 0 toasts nothing');
});

test('a signalled agent exit reads "exited (signal 9)" and keeps the crash toast', () => {
  const h = mkRenderer();
  h.liveRow('cx', { type: 'codex', cwd: '/w/c' });
  h.env.exitHandler('cx', 0, { expected: false, signal: 9, agentType: 'codex', missingTool: null });
  assert.strictEqual(exitedLabelOf(h.rows[0]), 'exited (signal 9) — click to resume');
  assert.strictEqual(h.calls.filter((c) => c[0] === 'showToast').length, 1);
});

for (const row of [
  { what: 'an expected agent exit', meta: { expected: true, signal: 15, agentType: 'claude' } },
  { what: 'a bash exit', meta: { expected: false, signal: null, agentType: null } },
]) {
  test(`${row.what} leaves no exited row`, () => {
    const h = mkRenderer();
    h.liveRow('s', { type: 'claude', cwd: '/w' });
    h.env.exitHandler('s', 0, row.meta);
    assert.deepStrictEqual(h.rows, []);
  });
}

test('clicking the exited row resumes through retrySpawnSession and mounts the seat', async () => {
  const retried = [];
  const h = mkRenderer({ api: { retrySpawnSession: async (n) => { retried.push(n); return { ok: true, io: 'stream' }; } } });
  h.liveRow('cx', { type: 'codex', cwd: '/w/c', team: 'T', effort: 'high', posture: 'bypass' });
  h.env.exitHandler('cx', 0, { expected: false, signal: null, agentType: 'codex' });
  h.calls.length = 0;
  await h.rows[0].listeners.click({ target: { closest: () => null } });
  assert.deepStrictEqual(retried, ['cx']);
  assert.deepStrictEqual(h.rows, [], 'the exited row is replaced');
  assert.deepStrictEqual(h.calls.map((c) => c[0]),
    ['markSeatIo', 'createTerminal', 'addSessionToSidebar', 'markSeatEffort', 'refreshSeatMcp', 'markSeatPosture', 'switchSession', 'refreshSidebarView']);
  assert.deepStrictEqual(h.calls[3], ['markSeatEffort', 'cx', 'high']);
  assert.deepStrictEqual(h.calls[4], ['refreshSeatMcp', 'cx']);
  assert.deepStrictEqual(h.calls[5], ['markSeatPosture', 'cx', 'bypass']);
  assert.deepStrictEqual(h.calls[0], ['markSeatIo', 'cx', 'stream']);
  assert.deepStrictEqual(h.calls[2], ['addSessionToSidebar', 'cx', 'codex', '/w/c', null, null, 'T', false, null, null, false]);
});

test('✕ on the exited row forgets the record', async () => {
  const forgot = [];
  const h = mkRenderer({ api: { forgetSession: async (n) => { forgot.push(n); } } });
  h.liveRow('cx', { type: 'codex', cwd: '/w/c' });
  h.env.exitHandler('cx', 1, { expected: false, signal: null, agentType: 'codex' });
  await h.rows[0].closeBtn.listeners.click({ stopPropagation() {} });
  assert.deepStrictEqual(forgot, ['cx']);
  assert.deepStrictEqual(h.rows, []);
});

test('restore and session:moved-in draw an exited payload row as the exited row', async () => {
  const payload = { name: 'cx', type: 'codex', cwd: '/w/c', exited: true, exitedAt: 5, exitCode: 0, exitSignal: null };
  const h = mkRenderer({ api: { restoreSessions: async () => [payload], getSidebarView: async () => ({ ok: false }) } });
  await h.restore();
  assert.strictEqual(h.rows.length, 1);
  assert.strictEqual(exitedLabelOf(h.rows[0]), 'exited (code 0) — click to resume');
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'mountRestoredSession'), []);
  const m = mkRenderer();
  m.env.movedInHandler({ ...payload, exitCode: 2 });
  assert.strictEqual(exitedLabelOf(m.rows[0]), 'exited (code 2) — click to resume');
});

test('✕ on a restored exited ticket-seat row warns that its worktree is removed unless it has uncommitted work', async () => {
  const payload = { name: 'cx', type: 'codex', cwd: '/w/c', exited: true, exitedAt: 5, exitCode: 0, exitSignal: null, worktreePath: '/wt/cx' };
  const h = mkRenderer({ api: { restoreSessions: async () => [payload], getSidebarView: async () => ({ ok: false }), forgetSession: async () => true } });
  await h.restore();
  assert.strictEqual(h.rows.length, 1, 'ENTER: the exited row is drawn');
  await h.rows[0].closeBtn.listeners.click({ stopPropagation() {} });
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'confirm'), [['confirm',
    'Forget session "cx"? It isn\'t running — this removes the saved entry. Its worktree /wt/cx is also removed from disk, unless it has uncommitted work (then nothing is removed).']]);
});

test('the forget confirm of a row with no known worktree still says a ticket seat\'s worktree goes', () => {
  const { forgetConfirmText } = require('../renderer/lib/format');
  assert.strictEqual(forgetConfirmText('Forget session "a"?', { name: 'a' }),
    'Forget session "a"? It isn\'t running — this removes the saved entry. If it is a ticket seat, its worktree is also removed from disk, unless it has uncommitted work (then nothing is removed).');
});

test('a reattach for a woken seat replaces its archived row with one live row', () => {
  const h = mkRenderer();
  const archived = h.env.document.createElement('div');
  archived.className = 'session-item archived';
  archived.dataset = { name: 'asst', type: 'claude', cwd: '/w' };
  h.rows.push(archived);
  h.env.sidebarMeta.set('asst', { createdAt: 1 });
  h.reattach({ name: 'asst', type: 'claude', cwd: '/w', backend: null, noWire: false, io: 'stream', background: true });
  assert.deepStrictEqual(h.rows, []);
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'addSessionToSidebar').map((c) => c.slice(1, 4)), [['asst', 'claude', '/w']]);
  assert.deepStrictEqual(h.calls.find((c) => c[0] === 'switchToNewSession'), ['switchToNewSession', 'asst', { agentInitiated: true }]);
});

function stashedRespawn(h) {
  const row = h.liveRow('s', { type: 'claude', cwd: '/w', fixFor: 'box1', ticket: 't4' });
  row.querySelector = (sel) => (sel === '.session-name' ? { textContent: 'Lab' } : null);
  h.env.exitHandler('s', 0, { expected: true, signal: 15, agentType: 'claude' });
  assert.deepStrictEqual(h.rows, [], 'ENTER: the expected exit removed the row');
  return () => h.reattach({ name: 's', type: 'claude', cwd: '/w', backend: null, noWire: false, io: 'pty', background: false });
}

test('a reattach after an expected exit rebuilds the row with the label, fix chip and ticket dot it had', () => {
  const h = mkRenderer();
  const reattach = stashedRespawn(h);
  reattach();
  assert.deepStrictEqual(h.calls.find((c) => c[0] === 'addSessionToSidebar'), ['addSessionToSidebar', 's', 'claude', '/w', 'Lab', null, null, false, null, 'box1', false]);
  assert.deepStrictEqual(h.calls.find((c) => c[0] === 'applyTicketBadge'), ['applyTicketBadge', 's', 't4']);
  assert.strictEqual(h.env.respawnSnapshots.has('s'), false, 'the snapshot is used once');
});

test('a respawn snapshot older than 60 s is not used', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const h = mkRenderer();
  const reattach = stashedRespawn(h);
  t.mock.timers.tick(60001);
  reattach();
  assert.deepStrictEqual(h.calls.find((c) => c[0] === 'addSessionToSidebar'), ['addSessionToSidebar', 's', 'claude', '/w', null, null, null, false, null, null, false]);
});

for (const row of [
  { what: 'an expected exit drops it and draws no failed row', expected: true, failedRows: 0 },
  { what: 'an unexpected exit draws its failed row', expected: false, failedRows: 1 },
]) {
  test(`a movingFailed entry: ${row.what}`, () => {
    const h = mkRenderer();
    h.liveRow('s', { type: 'claude', cwd: '/w' });
    h.env.movingFailed.set('s', { name: 's', type: 'claude', cwd: '/w', error: 'old process did not exit in time' });
    h.env.exitHandler('s', 0, { expected: row.expected, signal: 15, agentType: 'claude' });
    assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'removeSession'), [['removeSession', 's']], 'ENTER: the exit was handled');
    assert.strictEqual(h.calls.filter((c) => c[0] === 'addFailedSessionToSidebar').length, row.failedRows);
    assert.strictEqual(h.env.movingFailed.has('s'), false);
  });
}

const expectedExit = (h, name) => h.env.exitHandler(name, 0, { expected: true, signal: 15, agentType: 'claude' });
const callsOf = (h, what) => h.calls.filter((c) => c[0] === what);

test('A: an Edit Session restart whose respawn fails after the expected exit leaves one failed row', async () => {
  const h = mkRenderer({ api: { setSessionArgs: async () => { expectedExit(h, 's'); return { ok: false, error: 'Directory does not exist: /w' }; } } });
  const snap = { name: 's', type: 'claude', cwd: '/w', team: 'T' };
  h.liveRow('s', { type: 'claude', cwd: '/w', team: 'T' });
  const res = await h.out.setArgsOrFailRow('s', snap, true, [[], true]);
  assert.strictEqual(res.ok, false, 'ENTER: the save failed');
  assert.deepStrictEqual(callsOf(h, 'addFailedSessionToSidebar').map((c) => [c[1].name, c[1].type, c[1].cwd, c[1].team, c[1].error]),
    [['s', 'claude', '/w', 'T', 'Directory does not exist: /w']]);
});

test('A: an Edit Session restart that times out stashes the failed row for the late expected exit', async () => {
  const h = mkRenderer({ api: { setSessionArgs: async () => ({ ok: false, error: 'old process did not exit in time' }) } });
  h.liveRow('s', { type: 'claude', cwd: '/w' });
  await h.out.setArgsOrFailRow('s', { name: 's', type: 'claude', cwd: '/w' }, true, [[], true]);
  assert.strictEqual(callsOf(h, 'addFailedSessionToSidebar').length, 0, 'ENTER: nothing drawn while the seat is live');
  expectedExit(h, 's');
  assert.deepStrictEqual(callsOf(h, 'addFailedSessionToSidebar').map((c) => c[1].error), ['old process did not exit in time']);
});

test('B: a restart reply {ok:false} while the seat is live, then the expected exit, leaves one failed row', async () => {
  const h = mkRenderer({ api: { restartSession: async () => ({ ok: false, error: 'old process did not exit in time' }) } });
  h.liveRow('s', { type: 'codex', cwd: '/w/c' });
  await h.out.restartOrFailRow('s');
  assert.strictEqual(callsOf(h, 'addFailedSessionToSidebar').length, 0, 'ENTER: nothing drawn while the seat is live');
  assert.strictEqual(callsOf(h, 'showToast').length, 1, 'the failure still toasts');
  expectedExit(h, 's');
  assert.deepStrictEqual(callsOf(h, 'addFailedSessionToSidebar').map((c) => [c[1].name, c[1].type, c[1].cwd]), [['s', 'codex', '/w/c']]);
  assert.strictEqual(h.env.restartFailed.has('s'), false);
});

test('C: a respawnFailed context action after the expected exit draws one failed row, and a second does not double it', () => {
  const h = mkRenderer();
  h.liveRow('s', { type: 'claude', cwd: '/w', team: 'T' });
  expectedExit(h, 's');
  h.out.respawnFailed({ name: 's', type: 'claude', cwd: '/w', error: 'account dir x does not exist' });
  assert.deepStrictEqual(callsOf(h, 'addFailedSessionToSidebar').map((c) => [c[1].name, c[1].team, c[1].error]), [['s', 'T', 'account dir x does not exist']]);
  h.out.respawnFailed({ name: 's', type: 'claude', cwd: '/w', error: 'account dir x does not exist' });
  assert.strictEqual(callsOf(h, 'addFailedSessionToSidebar').length, 1);
});

test('C: a respawnFailed context action while the seat is live draws the failed row at its expected exit', () => {
  const h = mkRenderer();
  h.liveRow('s', { type: 'claude', cwd: '/w' });
  h.out.respawnFailed({ name: 's', type: 'claude', cwd: '/w', error: 'old process did not exit in time' });
  assert.strictEqual(callsOf(h, 'addFailedSessionToSidebar').length, 0, 'ENTER: nothing drawn while the seat is live');
  expectedExit(h, 's');
  assert.deepStrictEqual(callsOf(h, 'addFailedSessionToSidebar').map((c) => c[1].error), ['old process did not exit in time']);
});

test('D: a Delete Session kept by a timed-out exit leaves one archived row with the ✕ at its expected exit', async () => {
  const h = mkRenderer({ api: { confirmKill: async () => true, killSession: async () => ({ ok: false, error: 'process still running after 8s; worktree kept', live: true, worktreeRemoved: false, path: '/wt/s' }) } });
  h.liveRow('s', { type: 'claude', cwd: '/wt/s', ticket: 't9' });
  await h.out.deleteSessionRow('s');
  assert.strictEqual(callsOf(h, 'addArchivedSessionToSidebar').length, 0, 'ENTER: nothing drawn while the seat is live');
  expectedExit(h, 's');
  assert.deepStrictEqual(callsOf(h, 'addArchivedSessionToSidebar').map((c) => [c[1].name, c[1].type, c[1].cwd, c[1].ticket]), [['s', 'claude', '/wt/s', 't9']]);
});

test('D: a Delete Session whose tree removal failed after the exit draws one archived row', async () => {
  const h = mkRenderer({ api: { confirmKill: async () => true, killSession: async () => { expectedExit(h, 's'); return { ok: true, worktreeRemoved: false, error: 'locked', live: true, path: '/wt/s' }; } } });
  h.liveRow('s', { type: 'claude', cwd: '/wt/s' });
  await h.out.deleteSessionRow('s');
  assert.deepStrictEqual(callsOf(h, 'addArchivedSessionToSidebar').map((c) => c[1].name), ['s']);
  assert.strictEqual(callsOf(h, 'showToast').length, 1, 'the failure still toasts');
});

test('a Delete Session that removed the tree leaves no row', async () => {
  const h = mkRenderer({ api: { confirmKill: async () => true, killSession: async () => { expectedExit(h, 's'); return { ok: true, worktreeRemoved: true, live: true }; } } });
  h.liveRow('s', { type: 'claude', cwd: '/wt/s' });
  await h.out.deleteSessionRow('s');
  assert.ok(callsOf(h, 'removeSession').length >= 1, 'ENTER: the exit was handled');
  assert.deepStrictEqual([callsOf(h, 'addArchivedSessionToSidebar'), callsOf(h, 'addFailedSessionToSidebar'), h.rows], [[], [], []]);
});

test('C: a context reload whose create throws sends respawnFailed to the seat\'s workspace window', async () => {
  const { m } = mkProbe();
  const sent = [];
  m.windows.set('ws', { isDestroyed: () => false, webContents: { send: (...a) => sent.push(a) } });
  m.create = async () => { throw new Error('Directory does not exist: /gone'); };
  const entry = { name: 'rl', type: 'claude', cwd: '/gone', workspaceId: 'ws' };
  assert.strictEqual(m._coldRespawn('rl', entry, {}, '', 'reload'), true, 'ENTER: the reload was scheduled');
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(sent, [['session:context-action', { action: 'respawnFailed', name: 'rl', error: 'Directory does not exist: /gone', type: 'claude', cwd: '/gone' }]]);
  persistence.remove('rl');
});

test('an in-place model switch refused while live stashes nothing: the next unexpected exit draws the exited row', async () => {
  const h = mkRenderer({ api: { setSessionArgs: async () => ({ ok: false, error: "Model 'claude-nope-1' not found", inPlace: true }) } });
  h.liveRow('s', { type: 'claude', cwd: '/w' });
  await h.out.setArgsOrFailRow('s', { name: 's', type: 'claude', cwd: '/w' }, true, [[], true]);
  h.env.exitHandler('s', 1, { expected: false, signal: null, agentType: 'claude' });
  assert.strictEqual(exitedLabelOf(h.rows[0]), 'exited (code 1) — click to resume');
  assert.strictEqual(callsOf(h, 'addFailedSessionToSidebar').length, 0);
});

test('a restartFailed stash older than its TTL is ignored at the exit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const h = mkRenderer({ api: { restartSession: async () => ({ ok: false, error: 'Session not found in persistence' }) } });
  h.liveRow('s', { type: 'claude', cwd: '/w' });
  await h.out.restartOrFailRow('s');
  assert.strictEqual(h.env.restartFailed.has('s'), true, 'ENTER: the refusal stashed');
  t.mock.timers.tick(30001);
  h.env.exitHandler('s', 1, { expected: false, signal: null, agentType: 'claude' });
  assert.strictEqual(callsOf(h, 'addFailedSessionToSidebar').length, 0);
  assert.strictEqual(exitedLabelOf(h.rows[0]), 'exited (code 1) — click to resume');
});

const { exitLastOutput } = require('../session-manager');

const DIED = { expected: false, exitCode: 2, signal: null, elapsedMs: 100 };
const OUTPUT_ROWS = [
  ['refused flag with colour codes', { text: "\x1b[31merror:\x1b[0m unknown option '--nope'\r\n\r\n\x1b[2mtry --help\x1b[22m\r\n" }, "error: unknown option '--nope'\ntry --help"],
  ['more than 3 lines keeps the last 3', { text: 'one\ntwo\nthree\nfour\nfive\n' }, 'three\nfour\nfive'],
  ['a 500-character line is cut', { text: 'x'.repeat(500) }, 'x'.repeat(200)],
  ['400 characters in all', { text: `${'a'.repeat(200)}\n${'b'.repeat(200)}\n${'c'.repeat(200)}` }, `${'b'.repeat(199)}\n${'c'.repeat(200)}`],
  ['carriage-return progress and a bell', { text: 'load 10%\rload 90%\rbad model\x07\r\n' }, 'bad model'],
  ['other control characters', { text: 'a\x00b\x7fc\td\x85e' }, 'abc de'],
  ['a signal with code 0', { exitCode: 0, signal: 9, text: 'boom' }, 'boom'],
  ['elapsed 9999', { elapsedMs: 9999, text: 'boom' }, 'boom'],
  ['elapsed 10000', { elapsedMs: 10000, text: 'boom' }, null],
  ['expected', { expected: true, text: 'boom' }, null],
  ['code 0 with no signal', { exitCode: 0, text: 'boom' }, null],
  ['empty text', { text: '' }, null],
  ['whitespace only', { text: '  \r\n\t\n ' }, null],
];

for (const [what, over, want] of OUTPUT_ROWS) {
  test(`exitLastOutput: ${what}`, () => {
    assert.strictEqual(exitLastOutput({ ...DIED, ...over }), want);
  });
}

const MARKER = 'ZEBRAMARKER';
for (const io of ['pty', 'stream']) {
  test(`onProcExit: a ${io} seat dying at once sends its last output in the session-exit meta only`, async () => {
    const h = mkProbe();
    await h.spawn(`die-${io}`, 'claude', io);
    if (io === 'pty') h.output(`\x1b[31munknown option ${MARKER}\x1b[0m\r\n`);
    else h.io.stderr = `unknown option ${MARKER}\n`;
    h.fire({ exitCode: 2 });
    const meta = h.sent.find((a) => a[1] === 'session-exit')[4];
    assert.strictEqual(meta.lastOutput, `unknown option ${MARKER}`);
    const row = h.broadcast.find((a) => a[0] === 'ipc-message' && a[1].type === 'exit');
    assert.strictEqual(row[1].body, 'code=2 unexpected');
    const line = h.logged.filter((l) => l.startsWith(`session exit die-${io} `));
    assert.strictEqual(line.length, 1, 'ENTER: the exit log line was written');
    assert.ok(!JSON.stringify([h.broadcast, line]).includes(MARKER));
  });
}

test('onProcExit: a deliberate kill sends no last output', async () => {
  const h = mkProbe();
  const s = await h.spawn('killed');
  h.output(`${MARKER}\r\n`);
  s._userKilled = true;
  h.fire({ exitCode: 2 });
  assert.strictEqual(h.sent.find((a) => a[1] === 'session-exit')[4].lastOutput, null);
});

function toastFor(meta, showToast) {
  const block = slice('if (meta && meta.agentType && !meta.expected && (code', '\n  }\n');
  new Function('meta', 'code', 'name', 'showToast', block)(meta, 2, 'w', showToast);
}

const TOAST_ROWS = [
  ['with lastOutput', 'unknown option\ntry --help', 'w exited unexpectedly (code 2). Last output: unknown option / try --help'],
  ['without lastOutput', null, 'w exited unexpectedly (code 2).'],
];

for (const [what, lastOutput, want] of TOAST_ROWS) {
  test(`session-exit toast ${what}`, () => {
    const shown = [];
    toastFor({ agentType: 'claude', expected: false, lastOutput }, (msg) => shown.push(msg));
    assert.deepStrictEqual(shown, [want]);
  });
}

test('session-exit toast sets CLI output as text, never as HTML', () => {
  const made = [];
  const node = () => {
    const el = { classList: { add() {}, remove() {} }, appendChild() {}, addEventListener() {} };
    made.push(el);
    return el;
  };
  const document = { getElementById: () => node(), createElement: node };
  const showToast = new Function('document', 'requestAnimationFrame', 'setTimeout', `${fnSrc('showToast')}return showToast;`)(document, () => {}, () => {});
  toastFor({ agentType: 'claude', expected: false, lastOutput: '<img onerror=alert(1) src=x>' }, showToast);
  const body = made.find((el) => el.className === 'toast-msg');
  assert.strictEqual(body.textContent, 'w exited unexpectedly (code 2). Last output: <img onerror=alert(1) src=x>');
  assert.ok(made.every((el) => !String(el.innerHTML || '').includes('<img')));
});

const archivedLabelOf = (row) => (/<span class="session-archived-label"[^>]*>([^<]*)<\/span>/.exec(row.innerHTML) || [])[1];
const WAKE_LABELS = [
  { what: 'no list', wakeOn: undefined, label: 'asleep — click to wake; a message from its program wakes it too' },
  { what: 'message and reminder', wakeOn: ['message', 'reminder'], label: 'asleep — click to wake; a message from its program or a reminder wakes it too' },
  { what: 'reminder only', wakeOn: ['reminder'], label: 'asleep — click to wake; a reminder wakes it too' },
  { what: 'an empty list', wakeOn: [], label: 'asleep — click to wake' },
];

for (const [i, row] of WAKE_LABELS.entries()) {
  test(`a seat that falls asleep while the window is open keeps its row, marked asleep: ${row.what}`, async () => {
    const p = mkProbe();
    const name = `nap-${i}`;
    const h = mkRenderer({ drawArchived: true });
    await p.spawn(name, 'claude', 'stream');
    p.persistence.upsert({ name, class: 'assistant', sleep: { idleMs: 1000, ...(row.wakeOn ? { wakeOn: row.wakeOn } : {}) } });
    h.liveRow(name, { type: 'claude', cwd: '/w', team: 'T' });
    p.sent.length = 0;
    assert.deepStrictEqual(await p.m.sleep(name, { reason: 'idle' }), { ok: true, state: 'asleep' }, 'ENTER: the seat slept');
    p.fire({ exitCode: 0, signal: 15 });
    const events = p.sent.filter(([, ch]) => ch === 'session:context-action' || ch === 'session-exit');
    assert.deepStrictEqual(events.map(([, ch]) => ch), ['session:context-action', 'session-exit'], 'the notice is sent before the exit');
    for (const [, ch, ...a] of events) {
      if (ch === 'session-exit') h.env.exitHandler(...a);
      else { assert.strictEqual(a[0].action, 'retired'); h.out.retired(a[0]); }
    }
    assert.strictEqual(h.rows.length, 1, 'the row stays');
    assert.strictEqual(h.rows[0].className, 'session-item archived');
    assert.deepStrictEqual([h.rows[0].dataset.name, h.rows[0].dataset.team], [name, 'T']);
    assert.strictEqual(archivedLabelOf(h.rows[0]), row.label);
    assert.ok(h.rows[0].innerHTML.includes(`data-tip="${row.label}"`), 'the whole sentence is in the tip');

    const redrawn = mkRenderer({ drawArchived: true });
    const { archivedSnapshotFor } = require('../session-restore');
    redrawn.env.movedInHandler(archivedSnapshotFor({ manager: { teamNameFor: () => 'T' }, entry: p.persistence.get(name) }));
    assert.strictEqual(archivedLabelOf(redrawn.rows[0]), row.label, 'the same label after a window reload');
  });
}

test('a click on an asleep row wakes it through retrySpawnSession', async () => {
  const calls = [];
  const h = mkRenderer({ drawArchived: true, api: {
    retrySpawnSession: async (n) => { calls.push(['retry', n]); return { ok: true, io: 'stream' }; },
    unarchiveSession: async (n) => { calls.push(['unarchive', n]); },
  } });
  h.liveRow('nap', { type: 'claude', cwd: '/w' });
  h.out.retired({ name: 'nap', disposition: 'archive', cause: 'asleep', wakeOn: ['message'] });
  expectedExit(h, 'nap');
  assert.strictEqual(h.rows.length, 1, 'ENTER: the asleep row is drawn');
  await h.rows[0].listeners.click({ target: { closest: () => null } });
  assert.deepStrictEqual(calls, [['retry', 'nap'], ['unarchive', 'nap']]);
  assert.deepStrictEqual(h.rows, []);
  assert.strictEqual(callsOf(h, 'addSessionToSidebar').length, 1);
});

test('an archived row that did not fall asleep keeps its label, whatever its cause', () => {
  for (const [cause, label] of [['idle', 'paused after being idle — click to resume'], [undefined, 'archived — click to resume']]) {
    const h = mkRenderer({ drawArchived: true });
    h.liveRow('s', { type: 'claude', cwd: '/w' });
    h.out.retired({ name: 's', disposition: 'archive', cause });
    expectedExit(h, 's');
    assert.strictEqual(archivedLabelOf(h.rows[0]), label);
  }
});
