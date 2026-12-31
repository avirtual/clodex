'use strict';
// Plain Node (HTTP + `ws`), never electron: this file must stay out of the
// electron-boundary ALLOWED set. Loaded only by headless-main.js.

const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const https = require('https');
const { AsyncLocalStorage } = require('async_hooks');
const { WebSocketServer } = require('ws');
const { makeTokenGate, isLoopbackHost, originAllowed, originMismatch } = require('./auth-token');
const { validSocketPath, prepareSocket, finishSocket } = require('./web-socket-path');
const { escapeSafeTail } = require('./session-manager');
const { redactUrl } = require('./url-credentials');
const { THEME_KEYS } = require('./catalogs');
const { askRestart } = require('./restart-waiter');
const { SPEAK_MAX_CHARS } = require('./speakable');

const APP_VERSION = require('./package.json').version;

function viewerOnHost(remoteAddress) {
  const a = String(remoteAddress || '').toLowerCase().replace(/^::ffff:/, '');
  return a === '::1' || /^127\.\d+\.\d+\.\d+$/.test(a);
}

function proxiedRequest(req, boundPort) {
  const h = (req && req.headers) || {};
  if (h['x-forwarded-for'] || h.forwarded) return true;
  if (!h.host) return false;
  try {
    const u = new URL(`http://${h.host}`);
    if (boundPort > 0 && Number(u.port || 80) !== boundPort) return true;
    return !isLoopbackHost(u.hostname.replace(/^\[|\]$/g, ''));
  } catch { return true; }
}

function secureTransport(req) {
  if (viewerOnHost(req && req.socket && req.socket.remoteAddress)) return true;
  return /^https:\/\//i.test(String((req && req.headers && req.headers.origin) || ''));
}
const UPDATE_REPO = 'avirtual/clodex'; // mirrors main.js
const UPDATE_CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const MAX_SCROLLBACK = 2 * 1024 * 1024; // per-session ring; matches the engine's 2MB pendingOutput cap
const DEFAULT_WORKSPACE_ID = 'default';
const EXPORT_KEEP_MS = 10 * 60 * 1000;
const MAX_DELIVERED_EXPORTS = 64;
const EXPORT_PREFIX = /^[0-9a-f]{16}-/;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8', '.ico': 'image/x-icon',
};

// Deep-replace any Buffer with a {$type:'Buffer', b64} envelope so peer PTY bytes
// survive JSON.stringify (audit 1). Strings/numbers short-circuit, so the
// high-frequency pty-data path (a plain string) pays only one typeof check.
function encodeBuffers(v) {
  if (v == null || typeof v !== 'object') return v;
  if (Buffer.isBuffer(v)) return { $type: 'Buffer', b64: v.toString('base64') };
  if (Array.isArray(v)) return v.map(encodeBuffers);
  const out = {};
  for (const k of Object.keys(v)) out[k] = encodeBuffers(v[k]);
  return out;
}

const keepUndefined = (_k, v) => (v === undefined ? { $type: 'undefined' } : v);
function restoreUndefined(v) {
  if (v === null || typeof v !== 'object') return v;
  if (v.$type === 'undefined' && Object.keys(v).length === 1) return undefined;
  for (const k of Object.keys(v)) v[k] = restoreUndefined(v[k]);
  return v;
}

function sanitizeBasename(name) {
  return path.basename(String(name || '')).replace(/[/\\]/g, '').trim() || 'export';
}

function contentDisposition(base) {
  const fallback = base.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'export';
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(base).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`;
}

function createWebHost({ engine, log, port, host, socket, token, insecure = false, trustedTransport = false, userDataPath, registerHandlers, updateCheck = null, restartWaiter } = {}) {
  const manager = engine.manager;
  const exportsDir = path.join(userDataPath || os.homedir(), 'exports');
  const webDist = path.join(__dirname, 'web-dist'); // P3b esbuild output (may not exist yet)

  const als = new AsyncLocalStorage();
  const handlers = new Map();                 // channel → fn (handle + on share it)
  const conns = new Set();                    // all live connections
  let noticeSeq = Date.now();
  let updateInfo = null;
  let releasesCache = [];
  let updateRun = null;
  const workspaceConns = new Map();           // workspaceId → Set<conn>
  const workspaceHandles = new Map();         // workspaceId → the 5-method handle
  const scrollback = new Map();               // sessionName → attached-period pty-data ring
  const ringWorkspace = new Map();
  let menuSeq = 0, dialogSeq = 0;

  const gate = makeTokenGate(token);
  const checkToken = (provided) => gate.check(provided);
  const tokenFromReq = (req) => gate.fromReq(req);
  const socketMode = socket !== undefined && socket !== null;
  const refusing = !socketMode && !gate.configured && !isLoopbackHost(host) && !insecure;
  const canWriteTerminals = (conn) => !!conn && conn.authed === true;
  const foreignOrigin = (req) => (!gate.configured && !originAllowed(req, { ipHost: insecure })) || originMismatch(req) !== null;

  function fanEvent(workspaceId, channel, args) {
    if (channel === 'pty-data') {
      const [name, data] = args;
      const cur = (scrollback.get(name) || '') + (data || '');
      scrollback.set(name, escapeSafeTail(cur, MAX_SCROLLBACK));
      ringWorkspace.set(name, workspaceId);
    } else if (channel === 'session:moved-in') {
      const name = args[0] && args[0].name;
      if (name && ringWorkspace.has(name)) ringWorkspace.set(name, workspaceId);
    } else if (channel === 'session-exit') {
      scrollback.delete(args[0]);
      ringWorkspace.delete(args[0]);
      for (const c of conns) c.sized.delete(args[0]);
    }
    const set = workspaceConns.get(workspaceId);
    if (!set) return;
    const frame = { t: 'event', channel, args: args.map(encodeBuffers) };
    for (const c of set) c.send(frame);
  }

  function handleFor(workspaceId) {
    return {
      webContents: { send: (channel, ...args) => fanEvent(workspaceId, channel, args) },
      isDestroyed: () => !(workspaceConns.get(workspaceId) || new Set()).size,
      isFocused: () => [...(workspaceConns.get(workspaceId) || [])].some((c) => c.visible),
      show: () => fanEvent(workspaceId, 'focus-hint', []),
      focus: () => {},
    };
  }

  function attachConn(conn) {
    let set = workspaceConns.get(conn.workspaceId);
    if (!set) { set = new Set(); workspaceConns.set(conn.workspaceId, set); }
    const first = set.size === 0;
    set.add(conn);
    if (first) {
      const h = handleFor(conn.workspaceId);
      workspaceHandles.set(conn.workspaceId, h);
      manager.registerWindow(conn.workspaceId, h, { messages: true });
    }
  }

  function detachConn(conn) {
    speechOwners.delete(conn);
    const set = workspaceConns.get(conn.workspaceId);
    if (!set) return;
    set.delete(conn);
    if (set.size === 0) {
      // Last tab gone — unregister so the engine resumes detached-session
      // pendingOutput buffering, and drop our scrollback rings for this
      // workspace's sessions so they can't double up with the engine's replay
      // when a tab returns.
      workspaceConns.delete(conn.workspaceId);
      workspaceHandles.delete(conn.workspaceId);
      manager.unregisterWindow(conn.workspaceId);
      try {
        for (const s of manager.listForWorkspace(conn.workspaceId)) scrollback.delete(s.name);
      } catch { /* fake managers in tests may omit listForWorkspace */ }
      for (const [name, ws] of ringWorkspace) {
        if (ws !== conn.workspaceId) continue;
        scrollback.delete(name);
        ringWorkspace.delete(name);
      }
    }
  }

  // Replay the attached-period ring to a newly-joined tab. Empty for the FIRST
  // tab (nothing was attached before it), so the engine's pendingOutput replay
  // via app:restore-sessions covers that case; non-empty only for a LATE joiner
  // whose workspace was already attached — the one gap the engine buffer can't
  // cover (it fills only while detached). The two are therefore complementary.
  function replayScrollback(conn) {
    let sessions = [];
    try { sessions = manager.listForWorkspace(conn.workspaceId) || []; } catch { sessions = []; }
    for (const s of sessions) {
      const ring = scrollback.get(s.name);
      if (ring) conn.send({ t: 'event', channel: 'pty-data', args: [s.name, ring] });
    }
  }

  function popupMenu(template, e) {
    const conn = e && e.sender && e.sender.conn;
    if (!conn) return;
    const clickMap = new Map();
    let n = 0;
    const serialize = (items) => items.map((it) => {
      if (it.type === 'separator') return { type: 'separator' };
      const id = `i${n++}`;
      const out = { id, label: it.label, enabled: it.enabled !== false };
      if (it.type) out.type = it.type;              // radio / checkbox / normal
      if ('checked' in it) out.checked = !!it.checked;
      if (it.click) clickMap.set(id, it.click);
      if (it.submenu) out.submenu = serialize(it.submenu);
      return out;
    });
    const items = serialize(template);
    const menuId = `menu${menuSeq++}`;
    conn.pendingMenus.set(menuId, (itemId) => {
      const click = itemId != null && clickMap.get(itemId);
      if (click) als.run(conn, () => { try { click(); } catch (err) { log.error('web', `menu click: ${err.message}`); } });
    });
    conn.send({ t: 'menu-show', menuId, items });
  }

  function askDialog(kind, opts) {
    const conn = als.getStore();
    const cancel = kind === 'message'
      ? { response: (opts && Number.isInteger(opts.cancelId)) ? opts.cancelId : ((opts && opts.buttons ? opts.buttons.length - 1 : 0)) }
      : (kind === 'save' ? { canceled: true, filePath: undefined } : { canceled: true, filePaths: [] });
    if (!conn) return Promise.resolve(cancel);
    const dialogId = `dlg${dialogSeq++}`;
    return new Promise((resolve) => {
      const buttonCount = (opts && opts.buttons && opts.buttons.length) || 1;
      const unusable = (value) => value == null || (kind === 'message'
        && !(Number.isInteger(value.response) && value.response >= 0 && value.response < buttonCount));
      conn.pendingDialogs.set(dialogId, (value) => resolve(unusable(value) ? cancel : { value }));
      conn.send({ t: 'dialog-show', dialogId, kind, opts });
    });
  }

  async function showMessageBox(opts) {
    const r = await askDialog('message', opts);
    return ('response' in r) ? r : { response: r.value.response };
  }
  async function showSaveDialog(opts) {
    const r = await askDialog('save', opts);
    if (r.canceled) return r;
    // The handler writes to filePath directly (electron's dialog guarantees the
    // parent exists; here we must).
    try { fs.mkdirSync(exportsDir, { recursive: true }); } catch { /* surfaced by the write */ }
    const filePath = path.join(exportsDir, sanitizeBasename(r.value && r.value.filename));
    return { canceled: false, filePath };
  }
  async function showOpenDialog(opts) {
    const props = (opts && opts.properties) || [];
    const kind = props.includes('openFile') && !props.includes('openDirectory') ? 'file' : 'folder';
    let ask = opts;
    for (;;) {
      const r = await askDialog('open', ask);
      if (r.canceled) return r;
      const p = r.value && r.value.path;
      if (typeof p !== 'string' || !p) return { canceled: true, filePaths: [] };
      const error = openPathProblem(p, kind);
      if (!error) return { canceled: false, filePaths: [p] };
      ask = { ...opts, error, value: p };
    }
  }
  function openPathProblem(p, kind) {
    let st;
    try { st = fs.statSync(p); } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return `no such ${kind} on the node: ${p}`;
      return `cannot read this ${kind} on the node (${err.code}): ${p}`;
    }
    const matches = kind === 'file' ? st.isFile() : st.isDirectory();
    return matches ? null : `not a ${kind} on the node: ${p}`;
  }

  const toConn = (channel, ...args) => { const c = als.getStore(); if (c) c.pushEvent(channel, args); };
  const openExternal = (url) => toConn('open-external', url);
  const peerViewerOf = (conn) => {
    if (!conn) return null;
    if (!conn.peerViewer) {
      conn.peerViewer = {
        get onNode() { return conn.viewerOnHost === true && conn.proxied !== true && conn.viaTunnel !== true; },
        open: (url) => {
          if (conn.ws.readyState !== conn.ws.OPEN) return false;
          conn.pushEvent('open-external', [url]);
          return true;
        },
      };
    }
    return conn.peerViewer;
  };

// The browser cannot reach the engine's loopback proxyBase; the shim rewrites
// that origin to wirescopePublicBase. With proxyBase set and no public base the
// shim SUPPRESSES the link (renderer/web/api-shim.js `unreachableProxyUrl`)
// rather than opening a url the browser would resolve against its own machine.
  const wirescopeReach = () => {
    const s = (engine.stores && engine.stores.uiSettings) ? engine.stores.uiSettings.get() : {};
    const proxyBase = s.proxyEnabled ? redactUrl(s.proxyUrl || '').trim().replace(/\/+$/, '') : '';
    return { proxyBase, wirescopePublicBase: redactUrl(process.env.CLODEX_WIRESCOPE_PUBLIC_URL || '').trim().replace(/\/+$/, '') };
  };
  const revealSession = (name) => {
    const s = manager.sessions.get(name);
    if (!s) return { ok: false, error: `no session named ${name}` };
    engine.stores.workspaces.setView(s.workspaceId, { activeSession: name });
    toConn('open-workspace', s.workspaceId);
    return { ok: true };
  };
  const closeWorkspaceWindow = (id) => {
    const ptys = engine.getDrawerPtys && engine.getDrawerPtys();
    if (ptys) ptys.kill(id);
    const next = engine.stores.workspaces.sortedByRecent().find((w) => w.id !== id);
    fanEvent(id, 'open-workspace', [next ? next.id : DEFAULT_WORKSPACE_ID]);
  };
  const openPath = (p) => { toConn('open-path', p); return Promise.resolve(''); };
  const showItemInFolder = (p) => toConn('show-item-in-folder', p);
  const openInTerminal = (cwd) => toConn('open-in-terminal', cwd);
  const getAppVersion = () => APP_VERSION;
  const getDesktopPath = () => exportsDir;
  const deliveredExports = new Map();
  const inExports = (file) => path.dirname(file) === path.resolve(exportsDir);
  const dropDelivered = (file) => {
    const entry = deliveredExports.get(file);
    if (entry) clearTimeout(entry.timer);
    deliveredExports.delete(file);
  };
  const removeDelivered = (file) => {
    dropDelivered(file);
    if (!inExports(file)) return;
    try { fs.unlinkSync(file); } catch (err) {
      if (err.code !== 'ENOENT') log.error('web', `a downloaded export was not removed: ${err.code || 'unknown error'}`);
    }
  };
  const browserDownload = {
    prepare: (name) => {
      try { fs.mkdirSync(exportsDir, { recursive: true }); } catch {}
      return path.join(exportsDir, `${crypto.randomBytes(8).toString('hex')}-${sanitizeBasename(name)}`);
    },
    deliver: (e, filePath) => {
      const file = path.resolve(filePath);
      const base = path.basename(file);
      if (!inExports(file) || !EXPORT_PREFIX.test(base)) throw new Error('not a prepared export');
      dropDelivered(file);
      if (deliveredExports.size >= MAX_DELIVERED_EXPORTS) removeDelivered(deliveredExports.keys().next().value);
      const timer = setTimeout(() => removeDelivered(file), EXPORT_KEEP_MS);
      timer.unref();
      deliveredExports.set(file, { name: base.replace(EXPORT_PREFIX, ''), timer });
      e.sender.send('browser-download', base);
    },
  };

  const pushToPages = (channel, args, except) => { for (const c of conns) if (c !== except && canWriteTerminals(c)) c.pushEvent(channel, args); };
  const speechOwners = new Set();
  const ownerFile = userDataPath ? path.join(userDataPath, 'speech-owner.json') : null;
  const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
  const readOwnerHash = () => {
    if (!ownerFile) return null;
    try {
      const saved = JSON.parse(fs.readFileSync(ownerFile, 'utf8'));
      if (typeof saved?.sha256 === 'string' && /^[0-9a-f]{64}$/.test(saved.sha256)) return saved.sha256;
    } catch (err) {
      if (err.code === 'ENOENT') return null;
    }
    log.error('web', 'speech-owner.json is not readable as an owner record: no browser owns speech');
    return null;
  };
  const writeOwnerHash = (sha256) => {
    if (!ownerFile) return;
    const tmp = `${ownerFile}.tmp-${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ sha256 }), { mode: 0o600 });
      fs.renameSync(tmp, ownerFile);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch {}
      log.error('web', `speech-owner.json could not be written: ${err.code || 'unknown error'}`);
      removeOwnerFile();
    }
  };
  const removeOwnerFile = () => {
    if (!ownerFile) return;
    try { fs.unlinkSync(ownerFile); } catch (err) {
      if (err.code !== 'ENOENT') log.error('web', `speech-owner.json could not be removed: ${err.code || 'unknown error'}`);
    }
  };
  let ownerHash = readOwnerHash();
  let speechSeq = 0;
  let shownSeq = 0;
  const canSpeak = (conn) => canWriteTerminals(conn) && conn.ws.readyState === conn.ws.OPEN;
  const isSpeechToken = (given) => typeof given === 'string' && ownerHash !== null
    && Buffer.byteLength(given) === 32
    && crypto.timingSafeEqual(Buffer.from(hashToken(given)), Buffer.from(ownerHash));
  const dropSpeechOwners = (caller, reason) => {
    const others = [...speechOwners].filter((c) => c !== caller);
    speechOwners.clear();
    for (const c of others) c.pushEvent('speech-owner', [{ own: false, reason }]);
  };
  const speech = {
    own: (e, payload) => {
      const conn = e && e.sender && e.sender.conn;
      const action = payload && payload.action;
      if (!canSpeak(conn)) return { ok: false };
      if (action === 'claim') {
        const token = crypto.randomBytes(16).toString('hex');
        ownerHash = hashToken(token);
        writeOwnerHash(ownerHash);
        dropSpeechOwners(conn, 'moved');
        speechOwners.add(conn);
        return { ok: true, token };
      }
      if (action === 'resume') {
        if (!isSpeechToken(payload.token)) return { ok: false };
        speechOwners.add(conn);
        return { ok: true };
      }
      if (action === 'release') {
        if (speechOwners.has(conn)) {
          ownerHash = null;
          removeOwnerFile();
          dropSpeechOwners(conn, 'off');
        }
        return { ok: true };
      }
      return { ok: false };
    },
    focused: (e, name) => {
      const conn = e && e.sender && e.sender.conn;
      if (conn) conn.focusedSession = name;
    },
    offer: (name, say) => {
      const seat = manager.sessions.get(name);
      if (!seat) return false;
      let to = null;
      for (const c of speechOwners) {
        if (!canSpeak(c)) continue;
        if (c.workspaceId !== seat.workspaceId) continue;
        if (!c.shownSeq) continue;
        if (c.focusedSession !== name) continue;
        if (!to || c.shownSeq > to.shownSeq) to = c;
      }
      if (!to) return false;
      to.pushEvent('speak', [{ session: name, text: say.slice(0, SPEAK_MAX_CHARS), n: ++speechSeq }]);
      return true;
    },
  };
  const sizeGate = {
    admits: (e, name, cols, rows) => {
      const conn = e && e.sender && e.sender.conn;
      if (!conn) return true;
      if (!conn.shownSeq) return ![...conns].some((c) => c.workspaceId === conn.workspaceId && c.shownSeq && c.sized.has(name));
      const seat = manager.sessions.get(name);
      if (seat && !seat._dead && Number.isInteger(cols) && cols > 0 && Number.isInteger(rows) && rows > 0) conn.sized.add(name);
      return true;
    },
  };
  const setUiTheme = (name, sender) => {
    if (!THEME_KEYS.includes(name)) return;
    engine.stores.uiSettings.set({ theme: name });
    pushToPages('set-theme', [name], sender && sender.conn);
  };
  const runUpdateCheck = async () => {
    updateCheck.refreshReleases(UPDATE_REPO).then((rels) => { if (rels) releasesCache = rels; });
    const { updateInfo: latest, current } = await updateCheck.fetchLatestUpdate(UPDATE_REPO, getAppVersion);
    if (latest) {
      updateInfo = latest;
      pushToPages('update-available', [updateInfo]);
    }
    return { latest, current };
  };
  async function checkForUpdate(silent = true) {
    if (!updateCheck) return;
    try {
      if (!updateRun) updateRun = runUpdateCheck().finally(() => { updateRun = null; });
      const { latest, current } = await updateRun;
      if (silent && latest) {
        pushToPages('update-notice', [{ title: `Clodex ${latest.version} is available`, body: `You have ${current}. Click to view the release.`, url: latest.url }, ++noticeSeq]);
      } else if (!silent && !latest) {
        toConn('update-notice', { title: 'Clodex is up to date', body: `You're on the latest version (${current}).` }, ++noticeSeq);
      }
    } catch (err) {
      if (!silent) log.error('web', `update check failed: ${err.message}`);
    }
  }

  const deps = {
    ...engine,
    ...engine.stores,
    handle: (channel, fn) => handlers.set(channel, fn),
    on: (channel, fn) => handlers.set(channel, fn),
    popupMenu, showMessageBox, showSaveDialog, showOpenDialog,
    openExternal, openPath, showItemInFolder, openInTerminal, getAppVersion, getDesktopPath, browserDownload, speech, sizeGate,
    fs, https, os, path, log,
    UPDATE_REPO,
    checkForUpdate,
    getUpdateInfo: () => updateInfo, getReleasesCache: () => releasesCache,
    createWindow: () => {},                   // browser tabs self-navigate; workspace:new persists the record before calling this
    closeWorkspaceWindow, revealSession,
    openWirescopeWindow: (url) => openExternal(engine.ProxyClient.endpointTokenUrl(url)),
    openRemoteWindow: (_key, url) => openExternal(url),
    openPeerWeb: (id) => engine.openPeerWeb(id, peerViewerOf(als.getStore())),
    refreshAppMenu: () => {}, refreshTrayMenu: () => {}, setUiTheme,
    workspaceOfSender: (e) => (e && e.sender && e.sender.conn && e.sender.conn.workspaceId) || DEFAULT_WORKSPACE_ID,
    // The same resolution WITHOUT the default fallback, for the `wterm:*` and
    // selection handlers (ipc-handlers.js). Supplied here rather than left undefined
    // because those handlers fall back to the LOOSE helper when it is missing,
    // and the loose one above answers DEFAULT_WORKSPACE_ID — so an unresolved
    // sender would type into the default workspace's shell instead of being
    // refused, which is the exact failure the strict variant exists to prevent.
    workspaceOfSenderStrict: (e) => (e && e.sender && e.sender.conn && e.sender.conn.workspaceId) || null,
    // `plugin:invoke` is ONE channel for every plugin method and must stay
    // registered here — the web renderer's plugin UI rides it — so the gate
    // below cannot be the gate-by-absence the drawer services use. This is what
    // lets the plugin host refuse a desktop-only method per CALL.
    surfaceOfSender: () => 'web',
    // The `peer:wterm*` shell on a third machine must never have handlers in
    // THIS map: onFrame dispatches any registered channel by name, so
    // registration IS the capability. The `drawer:*` selection channels are
    // registered, and each call is checked in ipc-handlers.js. Both are set here
    // rather than inherited from the engine seam so the answer holds for
    // whatever engine this host is handed.
    enableDrawerServices: false,
    enableSelectionServices: true,
    // The LOCAL drawer terminal is NOT in that set (t227), and the reason is
    // one door down in this same map: `session:create` is ungated here, so a web
    // client can already spawn a `type: 'bash'` session — `$SHELL` on this box,
    // over the ordinary session PTY channels. Refusing `wterm:*` while that
    // stands open bought nothing and cost the tab. Written explicitly rather
    // than left to the engine default so this host's answer is readable here,
    // beside the refusal it deliberately does not share.
    enableLocalTerminal: true,
    enableTestBoxes: true,
    enableCtl: true,
    enableConsole: true,
    enableAccounts: true,
    enablePluginAdmin: false,
    enableOpAssistant: false,
    terminalWriteOfSender: (e) => canWriteTerminals(e && e.sender && e.sender.conn),
    secureTransportOfSender: (e) => (e && e.sender && e.sender.conn && e.sender.conn.secureTransport) === true,
  };
  (registerHandlers || require('./ipc-handlers').registerIpcHandlers)(deps);

// Deliberately absent from api-contract: reached by a raw invoke, so the
// desktop surface stays untouched.
  handlers.set('app:restart', () => {
    const why = engine.restartUnavailable ? engine.restartUnavailable() : null;
    if (why) return { ok: false, error: why };
    return askRestart({
      showMessageBox,
      waiter: restartWaiter,
      getSessions: () => Array.from(manager.sessions.values()),
      suiteJobs: () => engine.suiteRestartJobs(),
      restartNow: () => engine.restartClodex(),
    });
  });

  function nodeLogFile(conn) {
    const file = canWriteTerminals(conn) && engine.getNodeLogFile ? engine.getNodeLogFile() : null;
    return file ? { logFile: file } : {};
  }

  function onFrame(conn, frame) {
    if (!canWriteTerminals(conn)) {
      if (!frame || frame.t !== 'hello' || !checkToken(frame.token)) { conn.ws.close(); return; }
      conn.authed = true;
      conn.workspaceId = frame.workspaceId || DEFAULT_WORKSPACE_ID;
      conn.viaTunnel = frame.viaTunnel === true;
      attachConn(conn);
      conn.send({ t: 'welcome', workspaceId: conn.workspaceId, appVersion: APP_VERSION, home: os.homedir(), ...wirescopeReach(), ...nodeLogFile(conn), viewerOnHost: conn.viewerOnHost === true });
      replayScrollback(conn);
      return;
    }
    switch (frame && frame.t) {
      case 'invoke': {
        const fn = handlers.get(frame.channel);
        if (!fn) { conn.send({ t: 'reply', id: frame.id, ok: false, error: `no handler: ${frame.channel}` }); return; }
        const e = conn.senderToken;
        // The executor runs als.run synchronously (so the ALS store is active for
        // the handler's sync portion + its awaited continuations); a SYNC throw is
        // caught by the Promise constructor and becomes a rejection, so both sync
        // and async handler failures land in the same error reply.
        new Promise((resolve) => resolve(als.run(conn, () => fn(e, ...restoreUndefined(frame.args || [])))))
          .then((value) => conn.send({ t: 'reply', id: frame.id, ok: true, value }))
          .catch((err) => conn.send({ t: 'reply', id: frame.id, ok: false, error: (err && err.message) || String(err) }));
        break;
      }
      case 'send': {
        const fn = handlers.get(frame.channel);
        if (fn) als.run(conn, () => { try { fn(conn.senderToken, ...restoreUndefined(frame.args || [])); } catch (err) { log.error('web', `send ${frame.channel}: ${err.message}`); } });
        break;
      }
      case 'menu-pick': {
        const r = conn.pendingMenus.get(frame.menuId);
        if (r) { conn.pendingMenus.delete(frame.menuId); r(frame.itemId != null ? frame.itemId : null); }
        break;
      }
      case 'dialog-reply': {
        const r = conn.pendingDialogs.get(frame.dialogId);
        if (r) { conn.pendingDialogs.delete(frame.dialogId); r(frame.value != null ? frame.value : null); }
        break;
      }
      case 'visible':
        conn.visible = frame.visible !== false; // isFocused hint (default true)
        conn.shownSeq = frame.visible === true ? ++shownSeq : 0;
        break;
      default:
    }
  }

  function serveExports(req, res, rel) {
    let decoded;
    try { decoded = decodeURIComponent(rel); } catch { res.writeHead(400).end('bad path'); return; }
    const base = sanitizeBasename(decoded);
    if (decoded.includes('\0') || base === '.' || base === '..') { res.writeHead(400).end('bad path'); return; }
    const file = path.resolve(exportsDir, base);
    const delivered = deliveredExports.get(file);
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': contentDisposition(delivered ? delivered.name : base) });
      if (delivered && req.method === 'GET') {
        const { socket } = req;
        res.once('finish', () => { if (!socket.destroyed && !socket.errored) removeDelivered(file); });
      }
      res.end(buf);
    });
  }
  function serveStatic(req, res, pathname) {
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const file = path.join(webDist, rel);
    if (!file.startsWith(webDist + path.sep)) { res.writeHead(403).end('forbidden'); return; }
    fs.readFile(file, (err, buf) => {
      if (err) {
        fs.readFile(path.join(webDist, 'index.html'), (e2, idx) => {
          if (e2) { res.writeHead(404).end('web bundle not built (npm run build:web)'); return; }
          res.writeHead(200, { 'Content-Type': MIME['.html'] });
          res.end(idx);
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(buf);
    });
  }

  function handleRequest(req, res) {
    let pathname = '/';
    try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { /* keep default */ }
    // Unauthenticated liveness probe — exempt from the token gate so a compose
    // healthcheck can hit it without carrying the secret. Leaks only liveness.
    if (pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('ok'); return; }
    if (refusing) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Refusing to serve: bound to a non-loopback address with no CLODEX_WEB_TOKEN set. Set CLODEX_WEB_TOKEN, or CLODEX_WEB_INSECURE=1 to override.');
      return;
    }
    if (foreignOrigin(req)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('forbidden origin'); return; }
    if (!checkToken(tokenFromReq(req))) { res.writeHead(401).end('unauthorized'); return; }
    if (pathname.startsWith('/exports/')) return serveExports(req, res, pathname.slice('/exports/'.length));
    return serveStatic(req, res, pathname);
  }

  const server = http.createServer((req, res) => {
    try { handleRequest(req, res); } catch (err) {
      log.error('web', `request failed: ${err.message}`);
      if (res.headersSent) res.destroy();
      else res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('internal error');
    }
  });

  // Manual upgrade so the token gate runs before the WS handshake completes.
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    let upgraded = false;
    try {
      if (refusing || foreignOrigin(req) || !checkToken(tokenFromReq(req))) { socket.destroy(); return; }
      wss.handleUpgrade(req, socket, head, (ws) => { upgraded = true; wss.emit('connection', ws, req); });
    } catch (err) {
      log.error('web', `upgrade failed: ${err.message}`);
      if (upgraded) socket.destroy();
      else socket.end('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    }
  });

  wss.on('connection', (ws, req) => {
    const conn = {
      ws, authed: false, viewerOnHost: socketMode || viewerOnHost(req && req.socket && req.socket.remoteAddress), secureTransport: socketMode || trustedTransport === true || secureTransport(req), visible: true, shownSeq: 0, focusedSession: null, sized: new Set(), workspaceId: DEFAULT_WORKSPACE_ID,
      proxied: socketMode || proxiedRequest(req, server.address()?.port), pendingMenus: new Map(), pendingDialogs: new Map(),
      send: (frame) => { try { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame, frame.t === 'reply' ? keepUndefined : undefined)); } catch (err) { log.error('web', `send: ${err.message}`); } },
      pushEvent: (channel, args) => conn.send({ t: 'event', channel, args: args.map(encodeBuffers) }),
    };
    // isDestroyed is part of the sender shape, not an Electron detail a handler
    // may skip: a streaming handler guards every push with it, and a sender
    // missing it throws on the FIRST line into a catch that drops the stream
    // silently. handleFor's window-shaped sender answers it too; both senders
    // this file hands out must, or the two hosts diverge on liveness alone.
    conn.senderToken = {
      sender: {
        send: (channel, ...args) => conn.pushEvent(channel, args),
        isDestroyed: () => ws.readyState !== ws.OPEN,
        conn,
      },
    };
    conns.add(conn);
    ws.on('message', (raw) => {
      let frame; try { frame = JSON.parse(raw); } catch { return; }
      try { onFrame(conn, frame); } catch (err) { log.error('web', `frame ${frame && frame.t}: ${err.message}`); }
    });
    ws.on('close', () => {
      conns.delete(conn);
      if (conn.authed) detachConn(conn);
      // Resolve any pending menu/dialog as a dismiss so awaiting handlers unwind.
      for (const r of conn.pendingMenus.values()) { try { r(null); } catch {} }
      for (const r of conn.pendingDialogs.values()) { try { r(null); } catch {} }
    });
    ws.on('error', (err) => log.error('web', `socket: ${err.message}`));
  });

  let updateTimer = null;
  if (updateCheck) {
    checkForUpdate(true);
    updateTimer = setInterval(() => checkForUpdate(true), UPDATE_CHECK_INTERVAL);
  }

  let settleListened;
  const listened = new Promise((resolve) => { settleListened = resolve; });
  let closed = false;
  let socketReady = false;
  const reasonText = ({ reason, code }) => (typeof code === 'string' ? `${reason} ${code}` : reason);
  function socketFailed(refusal) {
    const reason = reasonText(refusal);
    log.warn('web', `web page did not start on its socket file: ${reason}; the node runs on without it`);
    settleListened({ listening: false, reason });
  }
  async function listenOnSocket() {
    if (!validSocketPath(socket)) { socketFailed({ reason: 'bad-path' }); return; }
    let prepared = await prepareSocket(socket);
    if (!prepared.ok && prepared.reason === 'error' && prepared.code === 'ENOENT') prepared = await prepareSocket(socket);
    if (closed) { settleListened({ listening: false, reason: 'closed' }); return; }
    if (!prepared.ok) { socketFailed(prepared); return; }
    server.listen(socket);
  }
  function socketListening() {
    const finished = finishSocket(socket);
    if (!finished.ok) { server.close(); socketFailed(finished); return; }
    socketReady = true;
    log.info('web', `web host listening on ${socket}${gate.configured ? ' (token required)' : " (no token, every process of the node's user can open it)"}`);
    settleListened({ listening: true, socket, refusing });
  }
  server.on('error', (err) => {
    if (server.listening) { log.error('web', `web server: ${socketMode ? reasonText({ reason: 'error', code: err.code }) : err.message}`); return; }
    if (socketMode) { socketFailed({ reason: 'listen', code: err.code }); return; }
    log.error('web', `web page did not start on port ${port}: ${err.message}; the node runs on without it`);
    settleListened({ listening: false, error: err });
  });
  server.on('listening', () => {
    if (socketMode) socketListening();
    else settleListened({ listening: true, port: server.address().port, refusing });
  });

  const listenArgs = host ? [port, host] : [port];
  if (socketMode) listenOnSocket().catch((err) => socketFailed({ reason: 'error', code: err && err.code }));
  else server.listen(...listenArgs, () => log.info('web', `web host listening on ${host || '*'}:${port}${token ? ' (token required)' : refusing ? ' (REFUSING: no token on a non-loopback bind)' : !isLoopbackHost(host) ? ' (INSECURE: no token on a non-loopback bind)' : ' (localhost-trust)'}`));

  return {
    listened,
    speech,
    notify(opts) {
      if (!opts) return;
      if (opts.finished) pushToPages('session-finished', [opts.finished, ++noticeSeq]);
      else if (opts.page === 'turn-failed' || opts.page === 'restart-gave-up') {
        const cut = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
        pushToPages('node-notice', [{ kind: opts.page, title: cut(opts.title, 120), body: cut(opts.body, 300) }, ++noticeSeq]);
      }
    },
    close() {
      closed = true;
      clearInterval(updateTimer);
      speechOwners.clear();
      for (const file of [...deliveredExports.keys()]) removeDelivered(file);
      try { for (const c of conns) c.ws.close(); } catch {}
      try { wss.close(); } catch {}
      try { server.close(); } catch {}
    },
// Port is read from the socket, not echoed from the request: a caller may pass 0.
// null until the listen callback fires. tokenGated says a token is required,
// never what it is.
    get info() {
      if (socketMode) return socketReady && server.listening ? { socket, tokenGated: gate.configured } : null;
      const addr = server.address();
      if (!addr || typeof addr.port !== 'number' || addr.port <= 0) return null;
      return { port: addr.port, tokenGated: gate.configured };
    },
    _server: server, _wss: wss, _handlers: handlers, _scrollback: scrollback, _workspaceConns: workspaceConns,
  };
}

module.exports = { createWebHost, viewerOnHost };
