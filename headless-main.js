'use strict';
require('./inspector-guard').installInspectorGuard();
const { BACKGROUND_FLAG, STARTABLE_FLAG, parseHostArgs, takeLaunchNonce, launchBackground, joinLaunch } = require('./headless-background');
const launchNonce = takeLaunchNonce(process.env);
// headless-main.js — the plain-Node entrypoint (`node headless-main.js`), the
// second host of engine.js (main.js being the Electron one). No Electron, no
// Xvfb: for the Linux spokes / future k8s. It resolves userDataPath + the
// electron seams (as log-only / real closures), stands the engine up, restores
// the persisted sessions, and wires SIGTERM/SIGINT/SIGHUP to a clean shutdown. There is
// deliberately NO app-menus/tray and NO windows
// — those are Electron-frontend concerns the engine does not need to run.
//
// Exit codes: 0 = clean SIGTERM/SIGINT/SIGHUP teardown · 1 = refused (pidfile held, a folder
// another Clodex holds or whose ownership cannot be established, a CLODEX_WORK_ROOT that cannot be used, or ownership lost) · 2 = unknown option, or options that exclude each other · 3 = --stop ran out of its wait · 64 = restart requested — a supervisor does the
// relaunch; see docs/notes/headless-restart.md for who may ask for one.
//
// node-pty is built on N-API, so the dev checkout's electron-rebuilt binary also loads under
// plain Node (measured on macOS arm64, Node 25.8.1, Electron 43.0.0; Linux and other versions
// not measured). Run `npm rebuild` on a scratch clone only, never rebuild node_modules in a
// tree the desktop app uses.

const os = require('os');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');
const { ensureDir, createLogRotation } = require('./fs-util');
const { defaultClodexHome } = require('./clodex-paths');
const { askBackgroundNode, clearLeftovers, controlFolders, lineWriter, openControl } = require('./headless-control');

const userDataPath = process.env.CLODEX_DATA_DIR
  ? path.resolve(process.env.CLODEX_DATA_DIR)
  : defaultUserDataPath();
const hostArgs = parseHostArgs(process.argv.slice(2));
if (hostArgs.refusal) {
  process.stderr.write(`clodex: ${hostArgs.refusal}\n`);
  process.exit(2);
}
if (hostArgs.command === BACKGROUND_FLAG) {
  launchBackground({ script: __filename, home: defaultClodexHome(), userDataPath, env: process.env })
    .then((code) => { process.exitCode = code; });
  return;
}
if (hostArgs.command === STARTABLE_FLAG) {
  process.exitCode = require('./headless-startable').printStartable({
    value: process.env.CLODEX_WORKSPACES, userDataPath, home: defaultClodexHome(),
    say: lineWriter(process.stdout), complain: lineWriter(process.stderr),
  });
  return;
}
if (hostArgs.command) {
  askBackgroundNode({ op: hostArgs.command.slice(2), home: defaultClodexHome(), userDataPath })
    .then((code) => { process.exitCode = code; });
  return;
}
const launched = joinLaunch(launchNonce);

const { maskSecrets } = require('./log-mask');
const { createEngine, noDesktopOpenPath } = require('./engine');
const { runningInSandboxBox } = require('./sandbox');
const { isWorkRootRefusal } = require('./work-root');
const { DEFAULT_WORKSPACE_ID } = require('./catalogs');

// ── userDataPath ── CLODEX_DATA_DIR wins; otherwise the platform default that
// `app.getPath('userData')` resolves to for a NON-packaged run of this codebase
// — the LOWERCASE dev name `clodex` (from package.json `name`), NOT the packaged
// productName `Clodex`. The Xvfb spokes launch via `xvfb-run npm start`
// (= `electron .`, dev mode), never the packaged bundle, so Electron derives
// userData from `name`; see the CLAUDE.md "userData rename" gotcha ("npm start
// uses lowercase clodex"). Matching it lets a bare `node headless-main.js`
// auto-adopt an existing Xvfb spoke's sessions.json unchanged. Do NOT "correct"
// this to capital-C to match productName — that points at an empty dir and
// silently loses every session on the first migration. To migrate from a
// PACKAGED build (e.g. a mac Clodex.app, capital-C) set CLODEX_DATA_DIR
// explicitly. Lowercase on all three platforms for the same reason: dev-Electron
// resolves to `~/Library/Application Support/clodex` / `%APPDATA%/clodex` too.
function defaultUserDataPath() {
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'clodex');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'clodex');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'clodex');
}
ensureDir(userDataPath);

// ── Ops log ── clodex.log in the registry root (same file the Electron host
// uses), mirrored to stdout/stderr in a foreground start so `journalctl -u clodex` / `docker logs` see it.
const REGISTRY_DIR = defaultClodexHome();
const LOG_FILE = path.join(REGISTRY_DIR, 'clodex.log');
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
const logRotation = createLogRotation({ file: LOG_FILE, limit: LOG_ROTATE_BYTES });
function initLog() {
  try { ensureDir(REGISTRY_DIR); } catch {}
  logRotation.start();
}
function writeLog(level, tag, message, fileOnly) {
  const line = `${new Date().toISOString()}  ${level}  [${tag}]  ${maskSecrets(message)}\n`;
  try { fs.appendFileSync(LOG_FILE, line); }
  catch { try { ensureDir(REGISTRY_DIR); fs.appendFileSync(LOG_FILE, line); } catch {} }
  logRotation.wrote(line);
  const out = level === 'ERROR' ? process.stderr : process.stdout;
  if (fileOnly || out.consoleClosed) return;
  try { out.write(line); } catch (e) { out.emit('error', e); }
}
function guardConsole(name, stream) {
  stream.on('error', (e) => {
    if (stream.consoleClosed) return;
    stream.consoleClosed = true;
    writeLog('WARN', 'log', `console stream ${name} closed (${(e && (e.code || e.message)) || 'unknown'}): logging to the file only`, true);
  });
}
guardConsole('stdout', process.stdout);
guardConsole('stderr', process.stderr);
const log = {
  info: (tag, message) => writeLog('INFO', tag, message),
  warn: (tag, message) => writeLog('WARN', tag, message),
  error: (tag, message) => writeLog('ERROR', tag, message),
  debug: (tag, message) => writeLog('DEBUG', tag, message),
};
if (launched) launched.adoptConsole(log);

const { takeNodeSecrets, nodeSecret } = require('./node-secrets');
try { takeNodeSecrets(process.env, { log }); } catch (e) {
  log.error('startup', `refusing to start without a token this node was told to use: ${e.message}`);
  process.exit(1);
}

const { takeHostFolders, refusalLine, heldLine, UNKNOWN_ADVICE } = require('./host-folder-lock');
const hostFolders = takeHostFolders({
  userDataPath, home: REGISTRY_DIR, kind: 'headless', version: require('./package.json').version, log,
  timeoutMs: parseInt(process.env.CLODEX_HOST_LOCK_WAIT_MS || '', 10) || undefined,
  onLost: (answer) => {
    log.error('startup', `folder ownership lost: ${refusalLine(answer)}`);
    process.exit(1);
  },
});
if (!hostFolders.ok) {
  log.error('startup', refusalLine(hostFolders));
  if (hostFolders.why === 'unknown') log.error('startup', UNKNOWN_ADVICE);
  process.exit(1);
}
if (!hostFolders.degraded) log.info('startup', heldLine({ userDataPath, home: REGISTRY_DIR }));

// ── Login-shell PATH ── a service launcher (systemd, docker) inherits a minimal
// PATH, so `claude`/`codex` from ~/.local/bin aren't resolvable. Always run
// (cheap, idempotent) — unlike the Electron host there is no isPackaged gate.
// Returns true when the merge was needed but FAILED (recorded into engine
// diagnostics — see main.js twin). A clean or no-op merge is false.
function fixPathFromLoginShell() {
  if (process.platform === 'win32') return false;
  const userShell = process.env.SHELL || '/bin/bash';
  try {
    const out = execSync(
      `${userShell} -ilc 'printf __CLODEX_PATH__%s__CLODEX_PATH__ "$PATH"'`,
      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const m = out.match(/__CLODEX_PATH__(.*?)__CLODEX_PATH__/);
    if (!m || !m[1]) return false;
    const shellPath = m[1].split(':').filter(Boolean);
    const current = (process.env.PATH || '').split(':').filter(Boolean);
    process.env.PATH = [...new Set([...shellPath, ...current])].join(':');
    return false;
  } catch (e) { log.warn('startup', `fixPathFromLoginShell failed: ${e.message}`); return true; }
}
// Captured for the createEngine `pathMergeFailed` seam (see main.js twin).
const pathMergeFailed = fixPathFromLoginShell();

// ── Env self-decontamination ── strip inherited CLAUDE_* markers and an
// agent-scoped ANTHROPIC_BASE_URL so PTY-spawned CLIs don't behave as nested
// child sessions (which silently blinds transcript writes). Semantics live in claude-env.js.
require('./claude-env').scrubInheritedClaudeMarkers(process.env);

// ── PTY-teardown crash net ── node-pty's native layer can throw a Napi error
// asynchronously as a PTY fd closes; benign during shutdown, loud otherwise.
let appQuitting = false;
process.on('uncaughtException', (err) => {
  const msg = err && (err.message || String(err));
  const isPtyTeardown = /Napi|pty|ioctl|EBADF|read of closed|file descriptor/i.test(msg || '');
  if (appQuitting && isPtyTeardown) { log.warn('crash', `suppressed PTY teardown during quit: ${msg}`); return; }
  log.error('crash', `uncaughtException: ${(err && err.stack) || msg}`);
  throw err;
});
process.on('unhandledRejection', (reason) => {
  log.error('crash', `unhandledRejection: ${(reason && reason.stack) || String(reason)}`);
});

const PID_FILE = path.join(userDataPath, 'headless.pid');
const { acquireLock, releaseLock } = require('./headless-lock');
function acquirePidLock() {
  const lock = acquireLock({ file: PID_FILE });
  if (lock.action === 'refuse') {
    log.error('startup', `another Clodex headless instance is running (pid ${lock.pid}); refusing to start`);
    process.exit(1);
  }
  if (lock.reason === 'dead') log.warn('startup', `stale pidfile (pid ${lock.pid} not running) — taking over`);
  if (lock.reason === 'reused') log.warn('startup', `stale pidfile (pid ${lock.pid} now belongs to another process) — taking over`);
}
function releasePidLock() {
  releaseLock({ file: PID_FILE });
}
acquirePidLock();
if (launched) launched.trimOutput();

let listenerRows = [];
let control = null;
const nodeFolders = controlFolders(userDataPath, REGISTRY_DIR);
try {
  clearLeftovers(nodeFolders);
  if (launched) {
    control = openControl({
      folders: nodeFolders,
      version: require('./package.json').version,
      status: () => ({ listeners: listenerRows, sessions: engine.manager.sessions.size }),
      stop: () => terminate('--stop'),
    });
  }
} catch (e) {
  if (launched) {
    log.error('startup', `refusing to start: ${e.message}`);
    releasePidLock();
    process.exit(1);
  }
  log.warn('startup', `leftover of a background node not removed: ${e.message}`);
}

// ── Engine ── the whole electron-free bootstrap, with headless seams.
initLog();
log.info('app', `startup — Clodex headless (pid ${process.pid}, dataDir ${userDataPath})`);

function restartNow() {
  let cut = [];
  try { cut = engine.suiteRestartJobs(); } catch {}
  log.info('app', restartNowLine(cut));
  if (webHost) { try { webHost.close(); } catch {} }
  try { engine.shutdown(); } catch {}
  if (control) control.release();
  releasePidLock();
  process.exit(64);
}

const { createHeadlessRestart, restartNowLine, signalCutLine } = require('./headless-restart');
function notifyOS(opts) {
  log.info('notify', `${(opts && opts.title) || ''}${opts && opts.body ? ` — ${opts.body}` : ''}`);
  if (webHost) webHost.notify(opts);
}
const headlessRestart = createHeadlessRestart({
  notifyOS,
  env: process.env,
  log,
  getSessions: () => Array.from(engine.manager.sessions.values()),
  restart: restartNow,
  lastInputAt: () => engine.manager.lastOperatorInputAt(),
  inFlightRuns: () => engine.manager.inFlightRestartHolds(),
  suiteJobs: () => engine.suiteRestartJobs(),
  fence: (on) => engine.fenceSuiteRunner(on),
  teamOf: (s) => engine.manager.teamNameOf(s.name, s.cwd),
  onEvent: (ev) => engine.manager.restartWaitEvent(ev),
  held: () => engine.hostHold.active(),
});
log.info('app', headlessRestart.supervised
  ? 'restart capability: supervised — [agent:reboot] will exit 64 once every session and the keyboard are idle'
  : 'restart capability: unsupervised — [agent:reboot] is refused (see CLODEX_SUPERVISED)');

function createEngineOrRefuse(opts) {
  try { return createEngine(opts); } catch (e) {
    if (!isWorkRootRefusal(e)) throw e;
    log.error('startup', e.message);
    if (control) control.release();
    releasePidLock();
    process.exit(1);
  }
}

const engine = createEngineOrRefuse({
  userDataPath,
  log,
  seams: {
    openPath: noDesktopOpenPath(log),
    hasDesktopApp: false,
    notifyOS,
    setAppQuitting: (v) => { appQuitting = v; },
    logFile: LOG_FILE,
    enableOpAssistant: false,
    pathMergeFailed,   // login-shell PATH merge outcome → diagnostics banner (Task 12)
    // Not "am I headless" but "am I inside a box": in-box has no docker (t903).
    enableSandbox: !runningInSandboxBox(process.env),
    // This box's browser frontend, for peers that want to reach it (t30). A
    // closure over the `webHost` let below, which is assigned AFTER this call
    // returns — so it reads live, and stays null when no web page is asked for
    // or the host failed to start. A consumer must see "no web host" rather
    // than a port nothing serves.
    webInfo: () => (webHost ? webHost.info : null),
    pageSpeech: () => (webHost && webHost.info ? webHost.speech : null),
    // App-menu / tray refresh hooks default to no-ops (there is no menu here).
    // restartHost is the human control (phone) and stays immediate;
    // restartHostWhenIdle is [agent:reboot], scanned mid-turn, so it waits.
    restartHost: restartNow,
    restartHostWhenIdle: headlessRestart.restartHostWhenIdle,
    restartUnavailable: headlessRestart.restartUnavailable,
    restartWaitState: headlessRestart.restartWaitState,
    restartWaitsForSuite: true,
    electronChild: null,
  },
});

const {
  peerWireAsked, webAsked, awaitListeners, restoreRow, notRestoredRow, buildStartupReport, startupLine,
} = require('./headless-startup-report');
const askedListeners = [peerWireAsked({
  server: engine.getRemoteServer(), error: engine.getRemoteError(), port: engine.stores.uiSettings.get().remotePort,
})];

const { workspacesToStart, startableIn, sessionCount, DISCOVERED_WHEN } = require('./startable-workspaces');
function savedWork() {
  let records = [];
  try {
    records = engine.stores.persistence.list();
    return { records, workspaces: engine.stores.workspaces.recorded() };
  } catch (e) {
    log.error('app', `saved sessions could not be read for the restore list: ${e && e.message}`);
    return { records: startableIn(records, DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_ID), workspaces: [] };
  }
}
const saved = savedWork();
const { ids: workspaceIds, source: workspaceSource, skipped: orphanWorkspaces } = workspacesToStart({
  value: process.env.CLODEX_WORKSPACES, ...saved, defaultId: DEFAULT_WORKSPACE_ID,
});
if (workspaceSource === 'discovered') {
  log.info('app', `${DISCOVERED_WHEN}, workspaces to restore: ${workspaceIds
    .map((wsId) => `${wsId} (${sessionCount(startableIn(saved.records, wsId, DEFAULT_WORKSPACE_ID).length)})`).join(', ')}`);
} else if (!workspaceIds.length) {
  log.warn('app', 'CLODEX_WORKSPACES is set but names no workspace: no session is restored');
}
if (orphanWorkspaces.length) {
  log.warn('app', `not restored, no workspace record: ${orphanWorkspaces.map((o) => `${o.id} (${sessionCount(o.sessions)})`).join(', ')}`);
}
const restoreRows = [];
const restoreDone = (async () => {
  if (process.env.CLODEX_SETUP_FAILED === '1') {
    restoreRows.push(...workspaceIds.map((wsId) => notRestoredRow(wsId, 'setup failed')));
    log.warn('app', 'environment degraded: setup failed — fix the bootstrap script and run sandbox rebuild; seats not restored');
    return;
  }
  for (const wsId of workspaceIds) {
    try {
      const rows = await engine.restoreSessionsForWorkspace(wsId, { quiet: true });
      const failed = (rows || []).filter((r) => r && r.failed).length;
      log.info('app', `restored workspace ${wsId}: ${(rows || []).length} entr${(rows || []).length === 1 ? 'y' : 'ies'}${failed ? `, ${failed} failed` : ''}`);
      restoreRows.push(restoreRow(wsId, rows));
    } catch (e) {
      log.error('app', `restore ${wsId} failed: ${e && e.message}`);
      restoreRows.push(notRestoredRow(wsId, 'restore failed'));
    }
  }
})();

// ── Web host ── the browser frontend (web-frontend Phase 3). Opt-in:
// a plain-Node HTTP+WS server that serves the renderer bundle
// and speaks the window.api contract over WS onto the same engine. Electron never
// loads this — it's the headless host's job. Optional CLODEX_WEB_TOKEN gates every
// route + the WS upgrade + the hello frame.
let webHost = null;
const webPort = parseInt(process.env.CLODEX_WEB_PORT || '', 10);
const webSocket = process.env.CLODEX_WEB_SOCKET || null;
if (webSocket || (Number.isInteger(webPort) && webPort > 0)) {
  let webError = null;
  const ignored = webSocket ? ['CLODEX_WEB_PORT', 'CLODEX_WEB_HOST'].filter((name) => (process.env[name] || '').trim()) : [];
  if (ignored.length) log.warn('web', `CLODEX_WEB_SOCKET is set, so ${ignored.join(' and ')} ${ignored.length === 1 ? 'is' : 'are'} ignored`);
  try {
    const { createWebHost } = require('./web-host');
    const { fetchLatestUpdate, refreshReleases } = require('./update-checker');
    webHost = createWebHost({
      engine, log,
      // CLODEX_WEB_HOST pins the bind interface (a deploy sets 127.0.0.1 so the
      // node's web GUI is loopback-only = tunnel-only). Unset OR empty/blank →
      // all-interfaces (the docker web path's port-map relies on it); trimmed so
      // a hand-edited `CLODEX_WEB_HOST=` reads as unset. A non-loopback bind with no
      // CLODEX_WEB_TOKEN refuses to serve (503) unless CLODEX_WEB_INSECURE=1.
      ...(webSocket ? { socket: webSocket } : { port: webPort, host: (process.env.CLODEX_WEB_HOST || '').trim() || null }),
      token: nodeSecret('CLODEX_WEB_TOKEN'),
      insecure: process.env.CLODEX_WEB_INSECURE === '1',
      trustedTransport: process.env.CLODEX_WEB_TRUSTED_TRANSPORT === '1',
      userDataPath,
      restartWaiter: {
        isArmed: headlessRestart.isArmed,
        state: headlessRestart.restartWaitState,
        arm: headlessRestart.restartHostWhenIdle,
        disarm: headlessRestart.disarm,
      },
      updateCheck: { fetchLatestUpdate, refreshReleases },
    });
    if (process.env.CLODEX_WEB_TRUSTED_TRANSPORT === '1') log.info('web', 'CLODEX_WEB_TRUSTED_TRANSPORT=1: every web connection counts as an encrypted transport for API keys');
  } catch (e) {
    webError = e;
    log.error('app', `web host failed to start: ${e && e.message}`);
  }
  askedListeners.push(webAsked({ port: webSocket ? 'a socket file' : webPort, webHost, error: webError }));
}

// ── Signals ── SIGTERM/SIGINT/SIGHUP → engine.shutdown() (kills PTYs, stops
// remote/peer/tunnel + timers) → exit 0. Replaces the Electron before-quit.
let terminating = false;
function terminate(sig) {
  if (terminating) return;
  terminating = true;
  log.info('app', `${sig} — engine.shutdown(), killing all sessions`);
  let cut = [];
  try { cut = engine.suiteRestartJobs(); } catch {}
  const cutLine = signalCutLine(sig, cut);
  if (cutLine) log.info('app', cutLine);
  if (webHost) { try { webHost.close(); } catch (e) { log.error('app', `web host close error: ${e && e.message}`); } }
  try { engine.shutdown(); } catch (e) { log.error('app', `shutdown error: ${e && e.message}`); }
  if (control) control.release();
  releasePidLock();
  process.exit(0);
}
process.on('SIGTERM', () => terminate('SIGTERM'));
process.on('SIGINT', () => terminate('SIGINT'));
process.on('SIGHUP', () => terminate('SIGHUP'));
const signalsInstalled = ['SIGTERM', 'SIGINT', 'SIGHUP'].every((sig) => process.listenerCount(sig) > 0);

let startupReport = null;
const listenersDone = awaitListeners(askedListeners).then((rows) => { listenerRows = rows; return rows; });
const reportOf = (listeners, restore) => buildStartupReport({ engine, signals: signalsInstalled, listeners, restore });
if (launched) {
  launched.announce({
    listeners: listenersDone, restore: restoreDone.then(() => restoreRows), opened: control.opened, report: reportOf, publish: control.publish, stop: terminate,
  });
}
Promise.all([listenersDone, restoreDone]).then(([listeners]) => {
  startupReport = reportOf(listeners, restoreRows);
  (startupReport.complete ? log.info : log.warn)('startup', startupLine(startupReport));
});
