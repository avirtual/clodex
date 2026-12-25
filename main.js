require('./inspector-guard').installInspectorGuard();
const electronChild = require('./electron-child').childScriptFromArgv(process.argv);
if (electronChild) {
  require('./electron-child').runChild(electronChild, require('electron'), process.argv);
  return;
}
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, Notification, Tray, nativeImage, session } = require('electron');
const { createDesktopHostLock, consumeOverride } = require('./desktop-host-lock');
const hostLockEnv = consumeOverride(process.env);
const https = require('https');
const path = require('path');
const { pathToFileURL } = require('url');
const os = require('os');
const fs = require('fs');
const { execSync, execFile } = require('child_process');
const { promisify } = require('util');
const { launchInBrowser } = require('./browser-launch');
const browserCache = {};
const { ensureDir } = require('./fs-util');
const { defaultClodexHome } = require('./clodex-paths');
const { maskSecrets } = require('./log-mask');
const { isExternallyOpenable, blobChildAllowed } = require('./external-link');
const { DEFAULT_WORKSPACE_ID, THEME_KEYS } = require('./catalogs');
const { createEngine } = require('./engine');
const { writeHostStamp } = require('./host-stamp');
const { takeHostFolders } = require('./host-folder-lock');
const { childSpawnSpec } = require('./electron-child');
const { relaunchOptions } = require('./inspector-guard');

const sandboxedChildWindow = () => ({
  action: 'allow',
  overrideBrowserWindowOptions: { webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } },
});



// Packaged macOS launches (Dock/Finder/Launchpad) inherit launchd's minimal PATH,
// so `claude`/`codex` from ~/.local/bin or /opt/homebrew/bin aren't resolvable.
// Returns true only when the merge was needed but the login shell failed.
function fixPathFromLoginShell() {
  if (!app.isPackaged) return false;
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
  } catch (e) {
    console.error('fixPathFromLoginShell failed:', e.message);
    return true;
  }
}
const pathMergeFailed = fixPathFromLoginShell();

// Inherited CLAUDE_* markers make PTY-spawned CLIs behave as nested child
// sessions. app.relaunch() then carries the clean env forward.
require('./claude-env').scrubInheritedClaudeMarkers(process.env);
const droppedConfigDir = require('./claude-env').dropInheritedConfigDir(process.env);

// Set this BEFORE engine.shutdown() on every quit path. Shutdown closes the
// windows, and `win.on('closed')` reads this flag to decide whether the close
// was explicit: still false there and quit drops each workspace from the restore
// set, collapsing the next launch to a single window.
let appQuitting = false;

// Last-resort net for node-pty. Its native layer (and internal socket teardown)
// can throw a Napi::Error asynchronously when a PTY fd closes — outside any
// try/catch we control — which otherwise aborts the whole app with SIGABRT.
// During shutdown that throw is benign (everything is being torn down anyway),
// so swallow it; at runtime we still crash loudly so real bugs aren't masked.
process.on('uncaughtException', (err) => {
  const msg = err && (err.message || String(err));
  const isPtyTeardown = /Napi|pty|ioctl|EBADF|read of closed|file descriptor/i.test(msg || '');
  if (appQuitting && isPtyTeardown) {
    console.error('Suppressed PTY teardown error during quit:', msg);
    try { log.warn('crash', `suppressed PTY teardown during quit: ${msg}`); } catch {}
    return;
  }
  try { log.error('crash', `uncaughtException: ${(err && err.stack) || msg}`); } catch {}
  throw err;
});

process.on('unhandledRejection', (reason) => {
  try { log.error('crash', `unhandledRejection: ${(reason && reason.stack) || String(reason)}`); } catch {}
});


// Two constraints a CLODEX_HOME override inherits: not under /tmp, where macOS's
// 3-day reaper deletes files beneath long-running sessions, and short, because
// run/{name}/agent.sock must fit the 104-char Unix socket path limit.
const REGISTRY_DIR = defaultClodexHome();



const LOG_FILE = path.join(REGISTRY_DIR, 'clodex.log');
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;

function initLog() {
  try {
    ensureDir(REGISTRY_DIR);
    const st = fs.statSync(LOG_FILE);
    if (st.size > LOG_ROTATE_BYTES) {
      try { fs.renameSync(LOG_FILE, `${LOG_FILE}.1`); } catch {}
    }
  } catch { /* file absent (first run) or unrotatable — writes create it */ }
}

function writeLog(level, tag, message) {
  try {
    const safe = maskSecrets(message);
    const line = `${new Date().toISOString()}  ${level}  [${tag}]  ${safe}\n`;
    fs.appendFileSync(LOG_FILE, line);
  } catch {
    try { ensureDir(REGISTRY_DIR); fs.appendFileSync(LOG_FILE, `${new Date().toISOString()}  ${level}  [${tag}]  ${maskSecrets(message)}\n`); } catch {}
  }
}

const log = {
  info: (tag, message) => writeLog('INFO', tag, message),
  warn: (tag, message) => writeLog('WARN', tag, message),
  error: (tag, message) => writeLog('ERROR', tag, message),
  debug: (tag, message) => writeLog('DEBUG', tag, message),
};

// Mirror only the STABLE engine singletons (manager + stores, built once); reach
// mutable peer/remote/tunnel singletons through engine.get*() on every call, or
// live reconciliation stops being visible here.
let engine = null;
let manager = null;
let workspaces, uiSettings, agentLibrary, skillLibrary, envScopes, promptLibrary, templates, execLibrary, mcpLibrary;




const UPDATE_REPO = 'avirtual/clodex';
const UPDATE_CHECK_INTERVAL = 6 * 60 * 60 * 1000; // 6 hours

const { refreshReleases, fetchLatestUpdate } = require('./update-checker');

let updateInfo = null; // { version, url }
let releasesCache = [];

async function checkForUpdate(silent = true) {
  refreshReleases(UPDATE_REPO).then((rels) => { if (rels) releasesCache = rels; });
  try {
    const { updateInfo: latest, current } = await fetchLatestUpdate(UPDATE_REPO, () => app.getVersion());
    if (latest) {
      updateInfo = latest;
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('update-available', updateInfo);
      }
      if (typeof refreshTrayMenu === 'function') refreshTrayMenu();
      if (silent && Notification.isSupported()) {
        const n = new Notification({
          title: `Clodex ${latest.version} is available`,
          body: `You have ${current}. Click to view the release.`,
        });
        n.on('click', () => shell.openExternal(updateInfo.url));
        n.show();
      }
    } else if (!silent) {
      if (Notification.isSupported()) {
        new Notification({
          title: 'Clodex is up to date',
          body: `You're on the latest version (${current}).`,
        }).show();
      }
    }
  } catch (err) {
    if (!silent) console.error('Update check failed:', err.message);
  }
}

function restartClodex() {
  quitGuard.passThrough();
  setTimeout(() => { app.relaunch(relaunchOptions()); app.quit(); }, 500);
}

const { classifyRestart, createIdleWaiter, giveUpBody, restartDetail, pendingDetail, createQuitGuard, quitGiveUpBody, restartWaitLogLine } = require('./restart-waiter');
const suiteRestartJobs = () => (engine ? engine.suiteRestartJobs() : []);
const idleWaiter = createIdleWaiter({
  getSessions: () => Array.from(manager.sessions.values()),
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h),
  restart: () => restartClodex(),
  lastInputAt: () => manager.lastOperatorInputAt(),
  inFlightRuns: () => manager.inFlightRestartHolds(),
  suiteJobs: suiteRestartJobs,
  fence: (on) => quitGuard.restartFence(on),
  log,
  teamOf: (s) => manager.teamNameOf(s.name, s.cwd),
  held: () => !!(engine && engine.hostHold.active()),
  onEvent: (ev) => {
    try { log.info('app', restartWaitLogLine(ev)); } catch {}
    if (manager) { try { manager.restartWaitEvent(ev); } catch {} }
  },
  notify: (asked, why, wait) => {
    try {
      if (Notification.isSupported()) new Notification({
        // "canceled" would be false on every render: this is the ONLY notify call
        // site and it is the cap's give-up. An operator cancel does not notify at
        // all — they pressed the button.
        title: 'Restart dropped',
        body: giveUpBody(asked, why, wait),
      }).show();
    } catch {}
  },
});
const quitGuard = createQuitGuard({
  suiteJobs: suiteRestartJobs,
  fence: (on) => { if (engine) engine.fenceSuiteRunner(on); },
  quit: () => app.quit(),
  ask: (model) => dialog.showMessageBox(model),
  notify: (jobs) => {
    try {
      if (Notification.isSupported()) new Notification({ title: 'Quit dropped', body: quitGiveUpBody(jobs) }).show();
    } catch {}
  },
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h),
});

// "Running" here means MID-TURN, not merely alive: idle seats --resume cleanly.
async function confirmRestartClodex() {
  if (idleWaiter.isArmed()) {
    const { response } = await dialog.showMessageBox({
      type: 'question',
      buttons: ['Restart Now', 'Cancel Pending Restart', 'Keep Waiting'],
      defaultId: 2,
      cancelId: 2,
      message: 'A restart is already pending.',
      detail: pendingDetail(suiteRestartJobs(), idleWaiter.state()),
    });
    if (response === 0) { idleWaiter.disarm(); restartClodex(); }
    // "Restart Now" above disarms silently — the pending request is fulfilled by
    // the restart it takes. Cancelling is the one exit that owes every agent
    // waiting on this restart the news that it is not coming.
    else if (response === 1) idleWaiter.disarm({ abandoned: true });
    return;
  }

  const { busy, idle } = classifyRestart(Array.from(manager.sessions.values()));
  const jobs = suiteRestartJobs();

  if (busy === 0 && !jobs.length) {
    const { response } = await dialog.showMessageBox({
      type: 'question',
      buttons: ['Restart', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      message: 'Restart Clodex?',
      detail: idle
        // "restored", not "resume": the idle count includes bash panes, which
        // reopen as fresh shells — only agent seats resume with context.
        ? `${idle} idle session${idle === 1 ? '' : 's'} will be restored after the restart.`
        : 'The app will quit and reopen.',
    });
    if (response === 0) restartClodex();
    return;
  }

  const { response } = await dialog.showMessageBox({
    type: 'question',
    buttons: ['Restart When Idle', 'Restart Now', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: 'Restart Clodex?',
    detail: restartDetail({ busy, idle, jobs }),
  });
  if (response === 0) idleWaiter.arm();
  else if (response === 1) restartClodex();
}

const { createAppMenus } = require('./app-menus');
const {
  buildTrayMenu, initTray, refreshTrayMenu, scheduleTrayRefresh,
  buildLibraryMenu, setUiTheme, buildAppMenu,
  refreshAppMenu, scheduleAppMenuRefresh, sendToFocused, revealSession,
} = createAppMenus({
  DEFAULT_WORKSPACE_ID, LOG_FILE, THEME_KEYS, path,
  checkForUpdate, confirmRestartClodex, createWindow,
  // getter deps (TDZ / whenReady-assigned — lazy)
  getManager: () => manager,
  getPeerManager: () => (engine ? engine.getPeerManager() : null),
  getSandboxManager: () => (engine ? engine.getSandboxManager() : null),
  getSuiteActivity: () => (engine ? engine.suiteActivityNow() : null),
  refreshSuiteActivity: () => (engine ? engine.refreshSuiteActivity() : undefined),
  getUpdateInfo: () => updateInfo,
  getUiSettings: () => uiSettings,
  getWorkspaces: () => workspaces,
  getAgentLibrary: () => agentLibrary,
  getSkillLibrary: () => skillLibrary,
  getPromptLibrary: () => promptLibrary,
  getTemplates: () => templates,
  listAllTemplates: () => (engine ? engine.listAllTemplates() : []),
  listAllPrompts: () => (engine ? engine.listAllPrompts() : []),
  getExecLibrary: () => execLibrary,
  getMcpLibrary: () => mcpLibrary,
  getEnvScopes: () => envScopes,
  getPluginHost: () => (engine ? engine.getPluginHost() : null),
  getHelpCorpus: () => (engine ? engine.getHelpCorpus() : null),
  getPluginUpdates: () => (engine ? engine.getPluginUpdates() : []),
  getTeams: () => (engine ? {
    listTeams: engine.listTeams,
    loadManifest: engine.loadManifest,
    teamsDir: engine.teamsDir,
    deleteCheck: engine.teamDeleteCheck,
    deleteTeam: engine.teamDeleteGated,
  } : null),
});


let wsWarnedOnce = false;
function persistWs(write) {
  try { write(); } catch (e) {
    if (wsWarnedOnce) return;
    wsWarnedOnce = true;
    log.warn('workspace', `not persisted: ${(e && e.message) || e}`);
  }
}

function createWindow(workspaceId = DEFAULT_WORKSPACE_ID) {
  const existing = manager.windowForWorkspace(workspaceId);
  if (existing) {
    existing.show();
    existing.focus();
    return existing;
  }

  let ws = workspaces.get(workspaceId);
  if (!ws) {
    ws = {
      id: workspaceId,
      name: workspaceId === DEFAULT_WORKSPACE_ID ? 'Workspace' : 'New Workspace',
      bounds: null,
    };
    persistWs(() => workspaces.upsert(ws));
  }

  const bounds = ws.bounds || { width: 1200, height: 800 };

  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width || 1200,
    height: bounds.height || 800,
    minWidth: 600,
    minHeight: 400,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#1a1a2e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: true,
      contextIsolation: false,
      additionalArguments: [`--workspace-id=${workspaceId}`],
    },
  });

  manager.registerWindow(workspaceId, win, { desktop: true });

  // External-link hardening (Task 16 / GH#6). This window runs
  // nodeIntegration:true, so a link that opens a child window or navigates the
  // frame away from our index.html would land REMOTE content in a privileged
  // context. Route http/https to the system browser and deny everything else
  // without opening it.
  const ownIndexUrl = pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (blobChildAllowed(url, win.webContents.getURL())) return sandboxedChildWindow();
    if (isExternallyOpenable(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    // Allow reloading our own page (Cmd+R re-navigates to the same file URL);
    // block any navigation away from it and hand http/https to the browser.
    if (url === ownIndexUrl) return;
    e.preventDefault();
    if (isExternallyOpenable(url)) shell.openExternal(url);
  });

  const saveBounds = () => {
    if (win.isDestroyed()) return;
    persistWs(() => workspaces.setBounds(workspaceId, win.getBounds()));
  };
  win.on('resize', saveBounds);
  win.on('move', saveBounds);

  persistWs(() => workspaces.touch(workspaceId));
  persistWs(() => workspaces.setOpen(workspaceId, true));
  win.on('focus', () => persistWs(() => workspaces.touch(workspaceId)));

  win.on('closed', () => {
    // An EXPLICIT close drops the workspace from the restore set; quit teardown
    // must not (quit closes every window — clearing here would collapse the
    // next launch to one window).
    if (!appQuitting) persistWs(() => workspaces.setOpen(workspaceId, false));
    // A workbench terminal belongs to its window and has no record to resume
    // from, so it dies with the window — unlike sessions, which survive a close
    // detached and replay their buffered output on reattach.
    if (engine) { const w = engine.getDrawerPtys(); if (w) w.kill(workspaceId); }
    // A PEER terminal dies with the window for the same reason, and this edge
    // is not optional: a close is not a navigation, so the listener below never
    // fires for it, and after unregisterWindow no future navigation for this
    // workspace can. Unlike the reload case there is no later edge to
    // self-heal, so a want left here strands an SSE, the far box's watcher mark
    // and a spawned shell permanently. Refcounted, so another window still
    // showing the seat keeps it.
    if (engine) { const pm = engine.getPeerManager(); if (pm) pm.dropWtermsForWindow(workspaceId); }
    manager.unregisterWindow(workspaceId);
    refreshAppMenu();
    refreshTrayMenu();
  });

  // Electron 35 replaced the positional (event, level, message) args with a
  // single event object; `level` is now a string ('info'|'warning'|'error'|
  // 'debug'), not a numeric index.
  win.webContents.on('console-message', (e) => {
    console.log(`[RENDERER ${String(e.level).toUpperCase()}]`, e.message);
  });

  // A RELOAD strands this window's peer terminals; the `closed` handler above
  // covers the other edge where a renderer stops existing. The renderer's
  // release edge (`releasePeer`) runs off renderer state, so a reload destroys
  // it while the main-side want lives on: a seat the fresh renderer does not
  // re-show keeps an open stream and a real shell on someone else's machine,
  // with nothing left that could ever close them.
  //
  // `did-start-navigation`, NOT `did-finish-load`: finish-load is the page's
  // `load` event, by which time the fresh renderer's own `peer:wtermOpen` has
  // very likely arrived — dropping there would routinely shoot down a terminal
  // the operator is actively watching.
  //
  // The bound this buys, stated exactly, because Electron does not promise the
  // stronger thing: the drop cannot remove a want from a LIVE renderer, since
  // the document placing wants is already being torn down. It is not ordered
  // against an `invoke` still in flight — one handled after the drop re-creates
  // the want, which then takes the dedupe path and gets no `replay`, so that
  // one reload degrades to the blank pane t224 pinned until the operator
  // hides and re-shows. Bounded and self-healing: the re-created want is owned
  // by the still-registered workspace, so the next navigation or the close hook
  // sheds it. It is NOT an orphan, which is what this ticket is about.
  //
  // The blank pane is fixed for the SOLE-OWNER case only, which is the common
  // one. When a second window still holds the seat, the drop decrements rather
  // than tearing down, so the reloading window's re-open takes the dedupe path,
  // and the serving side writes `replay` only at stream-open — no snapshot, so
  // that pane stays blank until the operator hides and re-shows it. Tearing the
  // shared stream down instead would blank the OTHER window's live pane, which
  // is worse; this is the deliberate trade, not an oversight.
  //
  // Main frame and cross-document only: an in-page navigation keeps the
  // document, so the renderer that placed the wants is still there holding them.
  // No first-load discriminator is needed — the initial loadFile fires this too,
  // and a workspace that owns no wants drops nothing.
  win.webContents.on('did-start-navigation', (details) => {
    if (!details || !details.isMainFrame || details.isSameDocument) return;
    const pm = engine ? engine.getPeerManager() : null;
    if (pm) pm.dropWtermsForWindow(workspaceId);
  });

  // Zoom is per-webContents and resets on load, so re-apply on every
  // did-finish-load (covers Cmd+R); the nudge refits xterm.
  win.webContents.on('did-finish-load', () => {
    const rec = workspaces.get(workspaceId);
    if (rec && typeof rec.zoomFactor === 'number' && rec.zoomFactor !== 1) {
      win.webContents.setZoomFactor(rec.zoomFactor);
      win.webContents.send('zoom-nudge');
    }
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (process.argv.includes('--devtools')) {
    win.webContents.openDevTools({ mode: 'bottom' });
  }
  return win;
}

// Loads REMOTE content: must not inherit the main window's
// nodeIntegration/contextIsolation:false.
const remoteWindows = new Map();
const remoteWindowClosedListeners = [];
const remoteWindowBoundsListeners = [];
function openRemoteWindow(key, url, opts = {}) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
  const page = opts.token ? `${url}?token=${encodeURIComponent(opts.token)}` : url;
  const bg = (typeof opts.backgroundColor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(opts.backgroundColor.trim()))
    ? opts.backgroundColor.trim()
    : '#1a1a2e';
  const title = typeof opts.title === 'string' && opts.title ? opts.title : null;
  const lockTitle = !!title && opts.lockTitle !== false;
  const existing = remoteWindows.get(key);
  if (existing && !existing.isDestroyed()) {
    existing.setBackgroundColor(bg);
    if (lockTitle) existing.setTitle(title);
    existing.loadURL(page);
    existing.show();
    existing.focus();
    return;
  }
  // Not mergeable with createWindow's BrowserWindow: the webPreferences below
  // are its exact inverse, and deliberately. This one loads REMOTE pages, so
  // it is sandboxed with no preload; the main window loads our own
  // index.html and needs nodeIntegration for the renderer's require(). Factoring
  // out a shared builder converges the two postures and hands remote content the
  // privileged one.
  const b = opts.bounds;
  const placed = b && ['x', 'y', 'width', 'height'].every((k) => Number.isInteger(b[k]));
  const win = new BrowserWindow({
    ...(placed ? { x: b.x, y: b.y } : {}),
    width: placed ? b.width : 1100,
    height: placed ? b.height : 800,
    minWidth: 600,
    minHeight: 400,
    backgroundColor: bg,
    title: title || 'Clodex',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, ...(opts.partition ? { partition: opts.partition } : {}) },
  });
  remoteWindows.set(key, win);
  if (lockTitle) win.on('page-title-updated', (e) => e.preventDefault());
  // A link inside the remote page should open in the system browser, not a
  // nested child window. No will-navigate guard here: this window is SUPPOSED
  // to navigate between remote URLs (unlike the main window, which only ever
  // loads our own index.html).
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    if (blobChildAllowed(u, win.webContents.getURL())) return sandboxedChildWindow();
    if (isExternallyOpenable(u)) shell.openExternal(u);
    return { action: 'deny' };
  });
  let boundsTimer = null;
  const emitBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (win.isDestroyed() || remoteWindows.get(key) !== win) return;
      const bounds = win.getBounds();
      for (const cb of remoteWindowBoundsListeners) {
        try { cb(key, bounds); } catch (e) { log.error('window', `remote window bounds handler failed: ${e.message}`); }
      }
    }, 500);
  };
  win.on('resize', emitBounds);
  win.on('move', emitBounds);
  win.on('closed', () => {
    clearTimeout(boundsTimer);
    if (remoteWindows.get(key) !== win) return;
    remoteWindows.delete(key);
    if (appQuitting) return;
    for (const cb of remoteWindowClosedListeners) {
      try { cb(key); } catch (e) { log.error('window', `remote window close handler failed: ${e.message}`); }
    }
  });
  win.loadURL(page);
}

function closeRemoteWindow(key) {
  const win = remoteWindows.get(key);
  remoteWindows.delete(key);
  if (win && !win.isDestroyed()) win.close();
}

function onRemoteWindowClosed(cb) {
  if (typeof cb === 'function') remoteWindowClosedListeners.push(cb);
}

function onRemoteWindowBounds(cb) {
  if (typeof cb === 'function') remoteWindowBoundsListeners.push(cb);
}

const WIRESCOPE_PARTITION = 'wirescope';
let wirescopeAuthHooked = false;

function hookWirescopeAuth() {
  if (wirescopeAuthHooked) return;
  wirescopeAuthHooked = true;
  session.fromPartition(WIRESCOPE_PARTITION).webRequest.onBeforeSendHeaders((details, callback) => {
    const top = details.webContents && !details.webContents.isDestroyed() ? details.webContents.getURL() : null;
    const auth = engine && engine.ProxyClient.headerAllowed(top, details.url) ? engine.ProxyClient.endpointAuth(details.url) : null;
    callback({ requestHeaders: auth ? { ...details.requestHeaders, Authorization: auth } : details.requestHeaders });
  });
}

function openWirescopeWindow(url, backgroundColor) {
  const opts = { title: 'wirescope', backgroundColor, lockTitle: false };
  if (!(engine && engine.ProxyClient.dashboardPage(url))) { openRemoteWindow('wirescope:ext', url, opts); return; }
  hookWirescopeAuth();
  const existing = remoteWindows.get('wirescope');
  if (existing && !existing.isDestroyed() && !engine.ProxyClient.endpointAuth(existing.webContents.getURL())) existing.destroy();
  openRemoteWindow('wirescope', url, { ...opts, partition: WIRESCOPE_PARTITION });
}

function workspaceOfSender(e) {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win) return DEFAULT_WORKSPACE_ID;
  for (const [wsId, w] of manager.windows) {
    if (w === win) return wsId;
  }
  return DEFAULT_WORKSPACE_ID;
}

// Same resolution WITHOUT the default-workspace fallback: null when the sender's
// window is gone. Only the wterm:* handlers use this — an in-flight keystroke
// from a closing window must not land in the default workspace's shell, whereas
// every other handler wants the fallback and would break without it.
function workspaceOfSenderStrict(e) {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win) return null;
  for (const [wsId, w] of manager.windows) {
    if (w === win) return wsId;
  }
  return null;
}


// Electron derives the single-instance lock from userData, so this setPath must
// stay ABOVE it or two instances share one lock on the default dir.
if (typeof process.env.CLODEX_DATA_DIR === 'string' && process.env.CLODEX_DATA_DIR !== '') {
  app.setPath('userData', path.resolve(process.env.CLODEX_DATA_DIR));
}
const singleInstance = app.requestSingleInstanceLock();
const hostLock = createDesktopHostLock({
  app, dialog, takeHostFolders, log, home: REGISTRY_DIR, env: hostLockEnv, singleInstance,
  beforeExit: () => { appQuitting = true; },
});
if (!singleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!hostLock.held()) return;
    const wins = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
    if (wins.length > 0) {
      const w = wins[0];
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
    } else {
      openWindowIfNone();
    }
  });
}

function openWindowIfNone() {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow(DEFAULT_WORKSPACE_ID);
  }
}

app.whenReady().then(() => {
  if (!hostLock.take()) return;
  initLog();
  const held = new Set();
  engine = createEngine({
    userDataPath: app.getPath('userData'),
    log,
    seams: {
      openPath: (p) => shell.openPath(p),
      openExternal: (url) => shell.openExternal(url),
      openRemoteWindow, closeRemoteWindow, onRemoteWindowClosed, onRemoteWindowBounds,
      notifyOS: (opts) => {
        try {
          if (!Notification.isSupported()) return;
          const n = new Notification(opts);
          if (held.size >= 50) held.delete(held.values().next().value);
          held.add(n);
          n.on('close', () => held.delete(n));
          n.on('click', () => {
            try {
              const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
              if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
              sendToFocused('request-open-inbox-drawer');
            } catch {}
          });
          n.show();
        } catch {}
      },
      setAppQuitting: (v) => { appQuitting = v; },
      appVersion: app.getVersion(),
      isPackaged: () => app.isPackaged,
      pathMergeFailed,
      logFile: LOG_FILE,
      // App-menu refresh hooks SessionManager + peer-wiring fire on change.
      // Late-bound forwarders onto the module consts createAppMenus produced at
      // module scope; nothing fires them synchronously during createEngine (the
      // schedulers are async), so manager is always assigned by the time they run.
      refreshAppMenu: (...a) => refreshAppMenu(...a),
      scheduleAppMenuRefresh: (...a) => scheduleAppMenuRefresh(...a),
      refreshTrayMenu: (...a) => refreshTrayMenu(...a),
      scheduleTrayRefresh: (...a) => scheduleTrayRefresh(...a),
      restartHost: () => restartClodex(),
      restartWaitsForSuite: true,
      restartWaitState: () => idleWaiter.state(),
      electronChild: (script, extraArgs) => childSpawnSpec({
        execPath: process.execPath, isPackaged: app.isPackaged, appPath: app.getAppPath(),
        script, extraArgs, env: process.env,
      }),
      thumbnail: async (buf) => {
        const img = nativeImage.createFromBuffer(buf);
        if (img.isEmpty()) return null;
        const { width, height } = img.getSize();
        if (Math.max(width, height) <= 256 && buf.length <= 64 * 1024) return null;
        const scaled = Math.max(width, height) > 256 ? img.resize(width >= height ? { width: 256 } : { height: 256 }) : img;
        return { mediaType: 'image/jpeg', data: scaled.toJPEG(70).toString('base64') };
      },
      // [agent:reboot] must NOT quit under the requesting seat: the intent is
      // scanned mid-turn, so an immediate relaunch destroys the turn boundary the
      // reboot notice is delivered across. Arming the same waiter the menu uses
      // holds the restart until every seat — the requester included — has been
      // idle for a sustained window. Never restartClodex() directly here.
      restartHostWhenIdle: (opts) => {
        idleWaiter.arm({ onAbandon: opts && opts.onAbandon, onProgress: opts && opts.onProgress, requester: opts && opts.requester });
      },
    },
  });
  manager = engine.manager;
  ({ workspaces, uiSettings, agentLibrary, skillLibrary, envScopes, promptLibrary, templates, execLibrary, mcpLibrary } = engine.stores);

  // WHETHER CLODEX IS FRONTMOST, which gates the automatic microphone re-arm.
  // Only this process can answer it: `app.isFocused()` is about the
  // APPLICATION, while a renderer's `document.hasFocus()` is about its window —
  // and a window reports focus perfectly happily while the app itself sits
  // behind a browser playing video, which is the case that got transcribed.
  //
  // Both Electron edges, because either alone is a stuck flag: `browser-window-
  // focus` without the blur never releases, and the blur without the focus
  // never re-arms. Seeded from the current answer so a launch into the
  // foreground does not wait for the first alt-tab.
  // THE APP-LEVEL EDGES CARRY THE ANSWER IN THEIR IDENTITY, and that is why
  // they are here rather than one more `app.isFocused()` read. The blur handler
  // runs while the app is still resigning active, where `isFocused()` is widely
  // observed to answer `true` — and this is the one read that decides "he
  // alt-tabbed away". Stuck true fails OPEN: the frontmost condition silently
  // becomes a no-op, the recorder arms behind a browser again, and no test can
  // see it because the value, not the shape of the call, is what went wrong.
  app.on('did-become-active', () => { try { manager.noteAppFocused(true); } catch {} });
  app.on('did-resign-active', () => { try { manager.noteAppFocused(false); } catch {} });

  // The cross-platform backstop, for the platforms the macOS-only pair above
  // does not cover. It RE-DERIVES the answer, so ON DARWIN — where that pair is
  // the authority — it must not be registered alongside them: on any ordering
  // where `browser-window-blur` runs after `did-resign-active`, the re-read
  // answers true while the app is still resigning and flips the flag back,
  // restoring the stuck-true no-op the pair exists to prevent. Hence the guard
  // below registers it only OFF darwin. The startup seed runs on every platform
  // — it reads once, before any edge, so it cannot undo one.
  const reportAppFocus = () => { try { manager.noteAppFocused(app.isFocused()); } catch {} };
  if (process.platform !== 'darwin') {
    app.on('browser-window-focus', reportAppFocus);
    app.on('browser-window-blur', reportAppFocus);
  }
  reportAppFocus();

  log.info('app', `startup — Clodex ${app.getVersion()} (electron ${process.versions.electron}, pid ${process.pid})`);
  if (droppedConfigDir) log.info('app', `dropped inherited CLAUDE_CONFIG_DIR=${droppedConfigDir}`);

  writeHostStamp(path.join(REGISTRY_DIR, 'run'), __dirname);

  checkForUpdate(true);
  setInterval(() => checkForUpdate(true), UPDATE_CHECK_INTERVAL);

  initTray();

  // ipc-handlers.js holds no electron require — the electron-backed transport and
  // GUI seams are passed from here. No BrowserWindow crosses the boundary; `e` is
  // an opaque sender token only this adapter unwraps, and a handler may use it
  // through exactly two methods, `send` and `isDestroyed`
  // (docs/renderer-events.md §C). The pass-through below is why the desktop side
  // of that cannot be tested: `e.sender` is Electron's own WebContents, which no
  // code of ours shrinks. Widening the set means widening web-host.js's token in
  // the same commit, or the two hosts diverge on whatever was added.
  const { registerIpcHandlers } = require('./ipc-handlers');
  registerIpcHandlers({
    ...engine,
    ...engine.stores,
    handle: (channel, fn) => ipcMain.handle(channel, fn),
    on: (channel, fn) => ipcMain.on(channel, fn),
    popupMenu: (template, e) =>
      Menu.buildFromTemplate(template).popup({ window: BrowserWindow.fromWebContents(e.sender) }),
    showMessageBox: (opts) => dialog.showMessageBox(BrowserWindow.getFocusedWindow(), opts),
    showSaveDialog: (opts) => dialog.showSaveDialog(BrowserWindow.getFocusedWindow(), opts),
    showOpenDialog: (opts) => dialog.showOpenDialog(opts),
    openExternal: (url) => shell.openExternal(url),
    openPath: (filePath) => shell.openPath(filePath),
    showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
    openInTerminal: (cwd) => execFile('open', ['-a', 'Terminal', cwd]),
    openInBrowser: (p) => launchInBrowser(p, { platform: process.platform, execFile: promisify(execFile), openExternal: (url) => shell.openExternal(url), openPath: (f) => shell.openPath(f), cache: browserCache }),
    getAppVersion: () => app.getVersion(),
    getDesktopPath: () => app.getPath('desktop'),
    fs, https, os, path, log,
    UPDATE_REPO, checkForUpdate,
    createWindow, openWirescopeWindow, workspaceOfSender, workspaceOfSenderStrict,
    closeWorkspaceWindow: (id) => { const win = manager.windowForWorkspace(id); if (win) win.close(); },
    // The desktop registrar's half of the plugin surface gate. A constant
    // because this registrar only ever serves BrowserWindows; the value is
    // supplied per-transport, exactly like workspaceOfSender, so a transport
    // that supplies nothing lands in the restricted branch by default.
    surfaceOfSender: () => 'desktop',
    secureTransportOfSender: () => true,
    refreshAppMenu, refreshTrayMenu, setUiTheme, revealSession,
    getUpdateInfo: () => updateInfo,
    getReleasesCache: () => releasesCache,
  });

  buildAppMenu();



  // Open least-recent first so the most recently focused window ends up on top.
  const sortedWorkspaces = workspaces.sortedByRecent();
  const toRestore = sortedWorkspaces.filter((w) => w.open);
  if (toRestore.length > 0) {
    for (const w of toRestore.reverse()) createWindow(w.id);
  } else if (sortedWorkspaces.length === 0) {
    createWindow(DEFAULT_WORKSPACE_ID);
  } else {
    createWindow(sortedWorkspaces[0].id);
  }

  app.on('activate', openWindowIfNone);

  if (process.env.CLODEX_DEV && !app.isPackaged) {
    try {
      require('./dev-reload').installDevReload({
        app, BrowserWindow,
        onRelaunch: () => { appQuitting = true; if (engine) engine.shutdown(); },
      });
    } catch (e) {
      console.error('[dev-reload] failed to install:', e.message);
    }
  }
});


app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  if (!quitGuard.beforeQuit(event)) return;
  appQuitting = true;
  idleWaiter.disarm(); // T32: don't let a pending idle-wait poll outlive the app
  if (engine) engine.shutdown();
});
