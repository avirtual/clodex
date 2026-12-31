// Seams, not conveniences: persistence/uiSettings/workspaces are assigned in
// app.whenReady() and are still in TDZ when this factory runs, so they must
// cross as getters — a captured value stays undefined forever. remoteServer /
// remoteError are main.js singletons this module writes and other code reads,
// hence get+set. No electron require here: this runs under a headless host.

const { pathFor, projectDirFor, workDirFor } = require('./clodex-paths');
const { seatWorkRoot } = require('./ticket-files');
const { SYSTEM_SENDERS, isReservedSenderName, reservedSenderError } = require('./system-senders');
const { spillDirFor } = require('./intent-spill');
const { durableMessageCopyOf } = require('./file-resolve');
const { planRemoteRestart } = require('./restart-waiter');
const { createTicketsStore } = require('./tickets-store');
const { templateEnvNotes } = require('./team-tickets');
const { createOperatorOps } = require('./operator-ops');
const { ledgerPicks } = require('./suite-client');
const { sanitizeSuiteRunner } = require('./stores');
const { boxArgsRefusal, boxArgsLabelRefusal, boxCustom, customName } = require('./box-args');
// Exec grants are LOCAL-ONLY — this pure leaf sanitizes them off the wire in both
// directions (require-const, like pathFor above; no injected-seam needed).
const { withoutExecGrants, withoutLocalOnly } = require('./session-args');
// Registry-aware strip (t8 F1). NOT intent-catalog's: its PRIVILEGED_INTENTS Set
// knows only core's verbs, so it passes plugin verbs — which are forced
// privileged — straight through to a remote caller's grant.
const { withoutPrivilegedIntentsFor } = require('./intent-registry');
const { isClaimEntry, isReservedSeatName, reservedSeatError, heldDir: pendingHeldDir } = require('./pending-store');
// Env scopes cross the wire on a create body — never trust the client: sanitize
// server-side (drops invalid/denied/newline keys) before it reaches create().
const { sanitizeFlat } = require('./env-scopes');
const { isAsleepAssistant } = require('./session-restore');
const { nodeSecret, blankWireSetting } = require('./node-secrets');
const { nodeSecretReadDeny, deniedRead } = require('./credential-sandbox');
const { redactUrl, hasUrlCredentials } = require('./url-credentials');
const { createSeatImport } = require('./seat-import');
// The peer-terminal grant (t219). A pure leaf shared with peer-client and the
// renderer so the three cannot disagree about what the operator granted.
const { shellCapGranted } = require('./peer-shell');
const { readVoiceCapabilityCached } = require('./voice-capability');
const { trackedSessionIds } = require('./session-info');
const { SESSION_ID_RE } = require('./seat-import');
const { briefPathFor, clientTokenPathFor, idleClearAfterMs, IDLE_CLEAR_MIN_MS } = require('./assistant-sleep');
const { claudeProjectDirFor } = require('./clodex-paths');
const { RELAY_ROSTER_TTL_MS } = require('./relay-protocol');
const { parseProfileYaml } = require('./memory-store');

const crypto = require('crypto');
const { wireEntry, offerEntry, engineSlots, engineCustom, engineLanes } = require('./box-offer');
const { setNotifying } = require('./offer-directory');

const CLIENT_TOKEN_RE = /^[\x21-\x7e]{16,512}$/;

const WIRE_PROMPT_MAX_BYTES = 4096;
const THUMB_CACHE_MAX = 200;

function createThumbnailer(thumbnail, log) {
  const cache = new Map();
  let queue = Promise.resolve();
  function remember(key, value) {
    cache.delete(key);
    cache.set(key, value);
    if (cache.size > THUMB_CACHE_MAX) cache.delete(cache.keys().next().value);
  }
  function encode(key, img) {
    const pending = queue
      .then(() => new Promise(setImmediate))
      .then(() => thumbnail(Buffer.from(img.data, 'base64'), img.mediaType))
      .then((out) => (out && typeof out.data === 'string' ? { mediaType: out.mediaType, data: out.data } : null));
    queue = pending.catch(() => {});
    remember(key, pending);
    pending.catch(() => { if (cache.get(key) === pending) cache.delete(key); });
    return pending;
  }
  async function thumbOne(img, onFail) {
    if (typeof img.data !== 'string') return img;
    const key = crypto.createHash('sha1').update(img.data).digest('hex');
    let pending = cache.get(key);
    if (pending) remember(key, pending);
    else pending = encode(key, img);
    try {
      const hit = await pending;
      return hit ? { n: img.n, ...hit } : img;
    } catch (e) {
      onFail(e);
      return { n: img.n, mediaType: img.mediaType, bytes: Buffer.byteLength(img.data, 'base64') };
    }
  }
  return async function thumbPage(messages) {
    if (typeof thumbnail !== 'function') return messages;
    let warned = false;
    const onFail = (e) => {
      if (warned) return;
      warned = true;
      log.warn('remote', `transcript thumbnail failed: ${e && e.message}`);
    };
    return Promise.all(messages.map(async (m) => {
      if (!Array.isArray(m.images)) return m;
      return { ...m, images: await Promise.all(m.images.map((img) => thumbOne(img, onFail))) };
    }));
  };
}

function wirePromptBody(value) {
  if (typeof value !== 'string') return null;
  if (Buffer.byteLength(value, 'utf8') > WIRE_PROMPT_MAX_BYTES) return null;
  return value;
}

const WALK_UP_CODES = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM']);

function realpathNearest(fs, path, p) {
  const tail = [];
  let probe = path.resolve(p);
  for (;;) {
    try {
      const real = fs.realpathSync(probe);
      return { ok: true, real: path.join(real, ...tail), exists: tail.length === 0 };
    } catch (e) {
      if (!e || !WALK_UP_CODES.has(e.code)) return { ok: false, error: e && e.message ? e.message : String(e) };
      const parent = path.dirname(probe);
      if (parent === probe) return { ok: false, error: 'unresolvable path' };
      tail.unshift(path.basename(probe));
      probe = parent;
    }
  }
}

function remoteReadRoots({ fs, path, REGISTRY_DIR, MSG_DIR, log, getWorkRoot, seatFolderSplit }, sess, name) {
  const realOf = (d) => { const r = realpathNearest(fs, path, d); return r.ok ? r.real : null; };
  const tasksOf = (base, ...under) => {
    const real = realOf(path.join(base, ...under, 'tasks'));
    const realBase = realOf(base);
    if (real && realBase && real === path.join(realBase, ...under, 'tasks')) return real;
    log.warn('remote', 'read root left out (folder-link): tasks');
    return null;
  };
  const roots = [];
  if (sess.cwd) {
    roots.push(realOf(sess.cwd), tasksOf(projectDirFor(REGISTRY_DIR, sess.cwd)));
    const work = seatWorkRoot({ seatFolderSplit, getWorkRoot });
    if (work) roots.push(tasksOf(work, path.basename(workDirFor(work, sess.cwd))));
  }
  roots.push(realOf(spillDirFor(REGISTRY_DIR, name)), realOf(path.join(MSG_DIR, name)));
  return roots.filter(Boolean);
}

function suiteRunnerForced(env) {
  return [
    ...(env.CLODEX_SUITE_RUNNER === '1' ? ['enabled'] : []),
    ...(env.CLODEX_SUITE_ISOLATION ? ['isolation'] : []),
    ...(env.CLODEX_SUITE_WORK ? ['work'] : []),
    ...(env.CLODEX_SUITE_BOX_IMAGE ? ['boxImage'] : []),
    ...(env.CLODEX_SUITE_LANE_MAX_MINUTES ? ['laneMaxMinutes'] : []),
  ];
}

function laneMinutesOf(forced, env, s) {
  if (!forced.includes('laneMaxMinutes')) return Number.isInteger(s.laneMaxMinutes) ? s.laneMaxMinutes : null;
  const raw = String(env.CLODEX_SUITE_LANE_MAX_MINUTES);
  const n = /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
  return n >= 0 && n <= 240 ? n : 0;
}

function suiteRunnerOptions(env, root, { platform = process.platform, setting = null } = {}) {
  const forced = suiteRunnerForced(env);
  const s = setting || {};
  if (!forced.includes('enabled') && s.enabled !== true) return null;
  const mb = Number(env.CLODEX_SUITE_PACK_MAX_MB);
  const data = env.CLODEX_DATA_DIR ? require('path').resolve(env.CLODEX_DATA_DIR) : null;
  const defaultWork = platform === 'darwin' ? require('path').join(root, 'suite-work') : '/var/lib/clodex-suite';
  const isolation = forced.includes('isolation') ? env.CLODEX_SUITE_ISOLATION : s.isolation;
  const boxImage = forced.includes('boxImage') ? env.CLODEX_SUITE_BOX_IMAGE : s.boxImage;
  const laneMaxMinutes = laneMinutesOf(forced, env, s);
  return {
    root: data || root,
    ...(data ? { oldRoot: root } : {}),
    work: env.CLODEX_SUITE_WORK || s.work || defaultWork,
    isolation: isolation === 'none' ? 'none' : 'user',
    boxImage: typeof boxImage === 'string' && /^sha256:[0-9a-f]{64}$/.test(boxImage) ? boxImage : null,
    limits: mb > 0 ? { packMaxBytes: Math.floor(mb * 1024 * 1024) } : {},
    ...(Number.isInteger(s.slots) && s.slots > 1 ? { slots: s.slots } : {}),
    ...(Array.isArray(s.shares) && s.shares.length ? { shares: s.shares } : {}),
    ...(s.buildBoxes === true ? { buildBoxes: true } : {}),
    ...(s.exclusive === 'ignore' ? { exclusive: 'ignore' } : {}),
    ...(laneMaxMinutes != null ? { laneMaxMinutes } : {}),
    ...(Array.isArray(s.boxArgs) && s.boxArgs.length ? { boxArgs: s.boxArgs, ...(s.boxArgsLabel ? { boxArgsLabel: s.boxArgsLabel } : {}) } : {}),
    forced,
  };
}

function suiteSlotsRefusal(v) {
  const { MAX_SLOTS } = require('./suite-runner');
  if (typeof v !== 'number') return `slots must be a number from 1 to ${MAX_SLOTS}`;
  if (!Number.isInteger(v)) return `slots must be a whole number from 1 to ${MAX_SLOTS}`;
  if (v < 1 || v > MAX_SLOTS) return `slots must be from 1 to ${MAX_SLOTS}, not ${v}`;
  return null;
}

function offerCallbacks({ getBoxOffer, getOfferFacts, offerDirectory, dialers, getSuiteEngine, onChange } = {}) {
  if (!offerDirectory || typeof getBoxOffer !== 'function' || typeof getOfferFacts !== 'function') return {};
  return {
    offerFor: (origin) => wireEntry(getBoxOffer(), getOfferFacts, origin, undefined, { slots: engineSlots(getSuiteEngine), custom: engineCustom(getSuiteEngine), lanes: engineLanes(getSuiteEngine) }),
    receiveOffers: ({ from, own }) => setNotifying(offerDirectory, { provenance: 'announce', source: from, name: from, offer: own }, onChange),
    listOffers: () => ({ own: offerEntry(getBoxOffer(), getOfferFacts, undefined, { slots: engineSlots(getSuiteEngine), custom: engineCustom(getSuiteEngine), lanes: engineLanes(getSuiteEngine) }), offers: offerDirectory.list() }),
    ...(dialers ? { noteDialer: (origin) => dialers.note(origin) } : {}),
  };
}

function startSuiteRunner(opts, { log, onActivity = null, load =() => require('./suite-runner'), loadBox = () => require('./suite-box') }) {
  try {
    const { createSuiteRunner, noneIsolation, userIsolation, statePaths } = load();
    const { forced, boxImage, boxArgs, boxArgsLabel, ...runnerOpts } = opts;
    const docker = loadBox().boxIsolation({ image: boxImage || null, work: opts.work, stateDir: statePaths(opts.root).dir, ...(boxArgs ? { boxArgs, boxArgsLabel: boxArgsLabel || null } : {}) });
    const runner = createSuiteRunner({
      ...runnerOpts,
      isolation: opts.isolation === 'none' ? noneIsolation() : userIsolation(),
      box: docker,
      log: (m) => log.warn('suite-runner', m),
      ...(onActivity ? { onActivity } : {}),
    });
    runner.start();
    return { runner, error: null };
  } catch (e) {
    const error = `runner mode is off: ${e.message} (work root ${opts.work}; set the work folder in Preferences ▸ Test boxes, or CLODEX_SUITE_WORK, to a folder this node can create and write)`;
    log.error('suite-runner', error);
    return { runner: null, error };
  }
}

function createRemoteWiring(deps) {
  const {
    path, fs, os, log,
    DEFAULT_WORKSPACE_ID, AGENT_NAME_RE, REGISTRY_DIR, MSG_DIR, OUTBOX_DIR, SELF_LABEL,
    parseCtxFile, countTurns, sliceSince, tailMessages, cachedTail, tailMeta, ensureDir, homeRelativize,
    claimOutbox, listOutboxOrigins,
    manager, proxyPoller, loadManifest, listTeams, gitWorktree, getWorkRoot, seatFolderSplit,
    operatorClients, operatorEvents, operatorRecords, operatorTeamReads, teamIdentity, teamOfSeat, seatTeams, opStartedAt,
    getPeerManager, getTunnelManager, getWebTunnelManager, getSandboxManager,
    restartClodex, restartClodexWhenIdle, restartUnavailable, restartSession, peerProxyView,
    readSessionArgs, applySessionArgs, restoreProxy,
    readSkillCatalog, applySessionSkills,
    fetchProxyContext, fetchProxyReport, fetchProxyBust,
    fetchSessionFiles, fetchFilePeek, fetchFileDiff,
    CLAUDE_TOOLS, getPromptLibrary, getAgentLibrary, getSkillLibrary, getHelpCorpus,
    getPersistence, getUiSettings, getWorkspaces, getNotifications, openRequests, getMemoryStore,
    getReminders, getAccounts, getOpAssistant,
    getRemoteServer, setRemoteServer, setRemoteError, getDrawerPtys,
    readRemoteEnvToken, resolveRemoteToken,
    appVersion, isPackaged,
    // The browser frontend's host, or null when this host has none (t30). A
    // getter because web-host.js starts after the engine builds this wiring.
    getWebInfo,
    // This box's wirescope, or null when it has none to forward to (t443).
    getWirescopeInfo,
    getNodeLogFile,
    getUserDataPath,
    getBoxOffer, getOfferFacts, offerDirectory, dialers,
    suiteDesk,
    thumbnail,
    onSuiteActivity = () => {},
    startRunner = startSuiteRunner,
    now = Date.now,
  } = deps;
  const operatorOps = REGISTRY_DIR ? createOperatorOps({ dir: REGISTRY_DIR, fs }) : null;
  const rosterLogged = new Map();
  const thumbPage = createThumbnailer(thumbnail, log);

  function argsProjection(base) {
    return {
      ...withoutLocalOnly(base),
      catalogs: {
        agents: base.agentCatalog || [],
        prompts: getPromptLibrary().list(),
        claudeTools: CLAUDE_TOOLS,
        proxyUrl: redactUrl(getUiSettings().get().proxyUrl),
        proxyUrlHasCredentials: hasUrlCredentials(getUiSettings().get().proxyUrl),
        proxyEnabled: getUiSettings().get().proxyEnabled,
      },
    };
  }

  function countParked(name) {
    const root = path.join(REGISTRY_DIR, 'pending');
    let dirs;
    try { dirs = [path.join(root, name), pendingHeldDir(root, name)]; } catch { return 0; }
    let n = 0;
    for (const dir of dirs) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      n += entries.filter((e) => e.isFile() && e.name.endsWith('.json') && !e.name.startsWith('.') && !isClaimEntry(e.name)).length;
    }
    return n;
  }

  function describeSession(name) {
    const sess = manager.sessions.get(name);
    const live = !!(sess && !sess._dead && sess.agentType);
    const entry = getPersistence().get(name);
    if (!(sess && !sess._dead) && !entry) return { ok: false, error: 'Session not found' };
    let transcriptPath = null;
    let count = null;
    if (live) {
      try { transcriptPath = fs.realpathSync(pathFor(REGISTRY_DIR, name, 'transcript')); } catch (e) { count = { ok: false, reason: e && e.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
      if (transcriptPath) count = countTurns(transcriptPath);
    } else if (entry && entry.class === 'assistant') {
      count = sleeperTurns(entry);
    }
    const base = readSessionArgs(name);
    const capabilities = base && base.ok
      ? {
        ...argsProjection(base),
        execGrants: (Array.isArray(base.execCommands) ? base.execCommands.map(String) : []).sort(),
      }
      : null;
    let turns = { turns: 0, lastTurnTs: null };
    if (count && count.ok) {
      turns = { turns: count.turns, lastTurnTs: count.lastTurnTs };
      if (count.skipped) Object.assign(turns, { turnsPartial: true, turnsSkipped: count.skipped });
    } else if (count) turns.turnsError = count.reason;
    return {
      ok: true,
      capabilities,
      activity: {
        ...turns,
        pendingMail: countParked(name),
        lastClear: (entry && entry.lastClear) || null,
        transcriptPath,
      },
    };
  }

  function clientTag(client) {
    if (!client) return '';
    const spoof = [...manager.sessions.keys()].some((k) => k.toLowerCase() === client) || SYSTEM_SENDERS.has(client) || /-(loop|watchdog)$/.test(client);
    if (spoof) { log.info('remote', `client tag refused: ${client}`); return ''; }
    return `(via ${client})`;
  }

  let inboxWatched = false;
  function watchInbox() {
    if (inboxWatched) return;
    const store = getNotifications && getNotifications();
    if (!store || typeof store.onChange !== 'function') return;
    inboxWatched = true;
    store.onChange((payload) => {
      const server = getRemoteServer();
      if (server) { try { server.notifyInbox(payload); } catch {} }
      try { manager._broadcast('notifications:changed', payload); } catch {}
    });
  }

  // An unrouted bash session leaves every stat below null — the viewer tolerates it.
  function sessionRow(sess) {
    const p = proxyPoller.snapshot(sess.name);
    let ctx = null;
    try {
      ctx = parseCtxFile(fs.readFileSync(pathFor(REGISTRY_DIR, sess.name, 'ctx'), 'utf-8'), { trustReported: sess.agentType === 'clodent', launchModel: sess._launchModel });
    } catch {}
    const wireTok = p && p.context && typeof p.context.inputTokens === 'number'
      ? p.context.inputTokens : null;
    return {
      name: sess.name,
      type: sess.type,
      io: sess.io === 'stream' ? 'stream' : 'pty',
      cwd: sess.cwd,
      workspace: (getWorkspaces().get(sess.workspaceId) || {}).name || '',
      workspaceId: sess.workspaceId || null,
      activityTs: typeof sess.activityTs === 'number' ? sess.activityTs : null,
      ...assistantFields(getPersistence().get(sess.name), sess.name),
      ...(sess._submitNudges ? { submitNudges: { fired: sess._submitNudges.fired, exhausted: sess._submitNudges.exhausted } } : {}),
      stats: {
        model: (p && p.model) || null,
        cost: p && p.cost && p.cost.usd != null ? p.cost.usd : null,
        requests: p && p.cost && p.cost.requests != null ? p.cost.requests : null,
        ctxTok: wireTok != null ? wireTok : (ctx && ctx.tok) || null,
        ctxSize: (ctx && ctx.size) || null,
        ctxPct: (ctx && ctx.pct != null) ? ctx.pct : null,
      },
    };
  }

  function profileStat(name) {
    let view = null;
    try { view = typeof getMemoryStore === 'function' ? getMemoryStore().profileGet(name) : null; } catch { view = null; }
    const has = !!(view && view.ok && view.profile);
    return { profile: has ? view.bytes : 0, profileUpdatedAt: has ? view.updatedAt : null };
  }

  function assistantFields(entry, name) {
    if (!entry || entry.class !== 'assistant') return {};
    return { class: 'assistant', state: entry.archivedAt ? 'sleeping' : 'awake', template: entry.template || null, sleep: entry.sleep || null, cost: entry.cost || null, wakes: entry.wakes || 0, memory: profileStat(name) };
  }

  function isSleeper(entry) {
    return !!(entry && entry.class === 'assistant' && entry.archivedAt && !manager.sessions.has(entry.name));
  }

  function sleeperRow(entry) {
    return {
      name: entry.name,
      type: entry.type,
      io: 'stream',
      cwd: entry.cwd,
      workspace: (getWorkspaces().get(entry.workspaceId) || {}).name || '',
      workspaceId: entry.workspaceId || null,
      activityTs: null,
      class: 'assistant',
      state: 'asleep',
      asleepAt: entry.asleepAt || null,
      sleepReason: entry.sleepReason || null,
      template: entry.template || null,
      sleep: entry.sleep || null,
      cost: entry.cost || null,
      wakes: entry.wakes || 0,
      memory: profileStat(entry.name),
      stats: { model: null, cost: null, requests: null, ctxTok: null, ctxSize: null, ctxPct: null },
    };
  }

  const wakesInFlight = new Map();
  function wakeOnce(name, reason) {
    if (wakesInFlight.has(name)) return wakesInFlight.get(name);
    const p = Promise.resolve().then(() => manager.wake(name, { reason })).finally(() => wakesInFlight.delete(name));
    wakesInFlight.set(name, p);
    return p;
  }

  function notifySessions() {
    if (getRemoteServer()) { try { getRemoteServer().notifySessions(); } catch {} }
  }

  const ticketsStore = createTicketsStore({ fs, path, clodexHome: REGISTRY_DIR });

  function peerRows() {
    const rows = getPeerManager() ? getPeerManager().statuses() : [];
    const tunnels = new Map((getTunnelManager() ? getTunnelManager().statuses() : []).map((t) => [t.id, t]));
    const webTuns = new Map(
      ((getWebTunnelManager && getWebTunnelManager()) ? getWebTunnelManager().statuses() : []).map((t) => [t.id, t]),
    );
    for (const st of rows) {
      st.tunnel = tunnels.get(st.id) || null;
      st.webTunnel = webTuns.get(st.id) || null;
    }
    return rows;
  }

  function ticketRows() {
    let names;
    try { names = listTeams(); } catch { return []; }
    const boards = new Map();
    for (const team of names) {
      let root;
      try { root = loadManifest(team).root; } catch { continue; }
      if (!boards.has(root)) boards.set(root, []);
      boards.get(root).push(team);
    }
    const out = [];
    for (const [root, teams] of boards) {
      const sole = teams.length === 1 ? teams[0] : null;
      for (const t of ticketsStore.withArchive(root, ticketsStore.read(root))) {
        if (t && t.id) out.push({ ...t, team: teams.includes(t.team) ? t.team : (names.includes(t.team) ? null : sole) });
      }
    }
    return out;
  }

  function resourceCallbacks() {
    const cbs = {};
    if (typeof getPeerManager === 'function') {
      cbs.listPeers = () => peerRows();
      cbs.getPeer = (id) => peerRows().find((p) => p && p.id === id) || null;
    }
    if (typeof listTeams === 'function') {
      cbs.listTeams = () => {
        let names;
        try { names = listTeams(); } catch { return []; }
        return names.map((name) => ({ name }));
      };
      cbs.getTeam = (name) => {
        let team;
        try { team = loadManifest(name); } catch { return null; }
        let activity = null;
        try { activity = manager.teamActivity(name); } catch {}
        return { ...team, activity };
      };
      cbs.listTickets = () => ticketRows();
    }
    const sandboxes = typeof getSandboxManager === 'function' ? getSandboxManager() : null;
    if (sandboxes) {
      cbs.listSandboxes = () => sandboxes.list();
      cbs.getSandbox = async (id) => {
        const row = sandboxes.list().find((b) => b && b.id === id);
        if (!row) return null;
        const inst = sandboxes.get(id);
        if (!inst) return null;
        const st = await inst.status();
        return {
          id: row.id,
          label: row.label,
          state: st && st.state != null ? st.state : null,
          ref: st && st.ref != null ? st.ref : null,
          sha: st && st.sha != null ? st.sha : null,
          ports: st && st.ports ? st.ports : null,
        };
      };
    }
    if (typeof getAgentLibrary === 'function') {
      cbs.listAgents = () => getAgentLibrary().list()
        .map(({ name, description, model, tools, disallowedTools }) => ({ name, description, model, tools, disallowedTools }));
      cbs.getAgent = (name) => getAgentLibrary().raw(name);
    }
    if (typeof getHelpCorpus === 'function') {
      cbs.listDocs = () => getHelpCorpus().list();
      cbs.getDoc = (name) => getHelpCorpus().get(name);
      cbs.getDocSection = (name, slug) => getHelpCorpus().section(name, slug);
      cbs.searchDocs = (q, limit) => getHelpCorpus().search(q, limit);
    }
    cbs.listWorktrees = (repo) => gitWorktree.listWorktrees(repo);
    return cbs;
  }

  function pushReattach(name, fallback) {
    const rec = getPersistence().get(name) || fallback || {};
    manager._sendToSession(name, 'session:context-action', { ...manager._reattachAction(name, rec.type, manager.resumeCwdOf(rec)), background: true });
  }

  function pushRowAfterRestart(name, out, entry) {
    if (out && out.ok && out.restarted) pushReattach(name, entry);
    else if (out && !out.ok && !out.inPlace) manager._sendRespawnFailed(name, getPersistence().get(name) || entry, out.error);
  }

  function spawnViaHandler(intent, cwd, onOk, label, handlerOpts = {}) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (out) => { if (settled) return; settled = true; clearTimeout(timer); resolve(out); };
      const timer = setTimeout(
        () => finish({ ok: false, error: `${label}: no reply from the spawn handler` }),
        60000,
      );
      if (typeof timer.unref === 'function') timer.unref();
      const onReply = (msg, data) => {
        const reply = String(msg || '');
        if (/^ok: spawned/.test(reply)) finish(onOk(reply, data));
        else finish({ ok: false, error: reply });
      };
      manager._handleSpawnIntent(
        { name: 'wire', type: 'claude', cwd, proxy: null },
        intent,
        { ...handlerOpts, operator: true, onReply },
      );
    });
  }

  function spawnTeamLead(name, teamName) {
    let team;
    try { team = loadManifest(teamName); }
    catch (e) { return { ok: false, error: `team spawn: ${e.message}` }; }
    if (name !== team.lead) {
      return { ok: false, error: `team spawn: only the lead of team "${teamName}" (${team.lead}) can be spawned by team` };
    }
    if (manager.sessions.has(name)) return { ok: false, error: `name taken "${name}"` };
    return spawnViaHandler({ name, cwd: team.root }, team.root,
      () => ({ ok: true, name, type: 'claude', team: teamName, lead: true }), 'team spawn');
  }

  function writeClientToken(name, token) {
    const p = clientTokenPathFor(REGISTRY_DIR, name);
    ensureDir(path.dirname(p));
    fs.writeFileSync(p, token, { mode: 0o600 });
    fs.chmodSync(p, 0o600);
  }

  function setClientToken(name, token) {
    if (typeof name !== 'string' || !AGENT_NAME_RE.test(name) || !getPersistence().get(name)) return { ok: false, code: 404, error: 'Session not found' };
    if (token === null || token === '') {
      try { fs.unlinkSync(clientTokenPathFor(REGISTRY_DIR, name)); }
      catch (e) { if (!e || e.code !== 'ENOENT') return { ok: false, code: 500, error: `cannot remove client token: ${e.message}` }; }
      log.info('session', `client token cleared for ${name}`);
      return { ok: true, set: false };
    }
    if (typeof token !== 'string' || !CLIENT_TOKEN_RE.test(token)) return { ok: false, code: 400, error: 'bad client token' };
    try { writeClientToken(name, token); }
    catch (e) {
      try { fs.unlinkSync(clientTokenPathFor(REGISTRY_DIR, name)); } catch {}
      return { ok: false, code: 500, error: `cannot write client token: ${e.message}` };
    }
    log.info('session', `client token set for ${name}`);
    return { ok: true, set: true };
  }

  function storeCreateToken(name, token, out) {
    try { writeClientToken(name, token); return { ...out, clientToken: true }; }
    catch (e) {
      log.error('session', `create ${name}: cannot write client token: ${e.message}`);
      try { fs.unlinkSync(clientTokenPathFor(REGISTRY_DIR, name)); } catch {}
      return { ...out, clientToken: false, warnings: [...(Array.isArray(out.warnings) ? out.warnings : []), 'client token not stored'] };
    }
  }

  function clearStaleClientToken(name) {
    try { fs.unlinkSync(clientTokenPathFor(REGISTRY_DIR, name)); }
    catch (e) { if (!e || e.code !== 'ENOENT') log.warn('session', `create ${name}: cannot remove stale client token: ${e && e.message}`); }
  }

  const creatingNames = new Set();

  async function spawnFromTemplate(name, template, rawCwdIn, mode = '') {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(template)) return { ok: false, error: 'template must be a library template name' };
    if (!AGENT_NAME_RE.test(name)) return { ok: false, error: `invalid name "${name}" — allowed [a-zA-Z0-9._-], 1-64 chars` };
    if (creatingNames.has(name)) return { ok: false, error: `name taken "${name}"` };
    creatingNames.add(name);
    try { return await spawnFromTemplateClaimed(name, template, rawCwdIn, mode); }
    finally { creatingNames.delete(name); }
  }

  async function spawnFromTemplateClaimed(name, template, rawCwdIn, mode) {
    if (manager.sessions.has(name) || getPersistence().get(name)) return { ok: false, error: `name taken "${name}"` };
    const rawCwd = mode === 'template' ? '' : rawCwdIn;
    const resolved = manager._resolveSpawnTemplate({ name: 'wire', cwd: rawCwd || os.homedir() }, template);
    const tpl = resolved && resolved.ok ? resolved.tpl : null;
    if (mode === 'template' && !(tpl && tpl.class === 'assistant')) return { ok: false, code: 403, error: 'create: this host accepts assistant templates only' };
    const cap = tpl && tpl.class === 'assistant' && tpl.sleep && Number(tpl.sleep.maxAwake) > 0 ? Number(tpl.sleep.maxAwake) : 0;
    const full = cap ? await manager.makeAwakeRoom(tpl.name || null, cap, name) : null;
    if (full) return full;
    let out;
    try {
      out = await spawnViaHandler({ name, ...(rawCwd ? { cwd: rawCwd } : {}), template }, rawCwd || os.homedir(), (reply, data) => {
        const m = /\((\w+)\)/.exec(reply);
        const notes = data ? templateEnvNotes((tpl && tpl.name) || template, data.dropped, data.badType) : [];
        return { ok: true, name, type: m ? m[1] : 'claude', template, ...(notes.length ? { warnings: notes } : {}) };
      }, 'template spawn', cap ? { awakeHeld: true } : {});
    } finally { if (cap) manager.releaseAwakeRoom(tpl.name || null, name); }
    if (out.ok) notifySessions();
    log.info('session', `create ${name} from template ${template} via peer${out.ok ? '' : ` failed: ${out.error}`}`);
    return out;
  }

  function exportMemory(name) {
    const entry = getPersistence().get(name);
    if (!entry) return { ok: false, code: 404, error: 'Session not found' };
    if (entry.class !== 'assistant') return { ok: false, error: 'not an assistant seat' };
    let brief = null;
    try { brief = fs.readFileSync(briefPathFor(REGISTRY_DIR, name), 'utf8'); } catch {}
    return { ok: true, name, units: getMemoryStore().list(name), brief };
  }

  function profileSeat(name) {
    const entry = getPersistence().get(name);
    if (!entry) return { ok: false, code: 404, error: 'Session not found' };
    if (entry.class !== 'assistant') return { ok: false, code: 400, error: 'not an assistant seat' };
    return null;
  }

  function profileReply(name, view) {
    if (!view || !view.ok) return { ok: false, code: 400, error: (view && view.error) || 'profile failed' };
    if (!view.profile) return { ok: true, name, profile: null, yaml: null, bytes: 0, updatedAt: null };
    return { ok: true, name, profile: view.profile, yaml: view.yaml, bytes: view.bytes, updatedAt: view.updatedAt };
  }

  function getProfile(name) {
    return profileSeat(name) || profileReply(name, getMemoryStore().profileGet(name));
  }

  function setProfile(name, input, { merge = true } = {}) {
    const refused = profileSeat(name);
    if (refused) return refused;
    let data = input && input.data;
    if (input && typeof input.yaml === 'string') {
      try { data = parseProfileYaml(input.yaml); }
      catch (e) { return { ok: false, code: 400, error: `bad profile YAML: ${e.message}` }; }
    }
    const out = profileReply(name, getMemoryStore().profileSet(name, data, { merge }));
    if (out.ok) { try { manager._refreshOperatorDigest(name); } catch {} }
    return out;
  }

  function deleteProfile(name) {
    const refused = profileSeat(name);
    if (refused) return refused;
    const out = getMemoryStore().profileDelete(name);
    if (out && out.ok) { try { manager._refreshOperatorDigest(name); } catch {} }
    return out && out.ok ? { ok: true, existed: out.existed } : { ok: false, code: 400, error: (out && out.error) || 'profile delete failed' };
  }

  function claudeTranscriptFile(entry, id) {
    if (entry.type !== 'claude') return null;
    const root = (entry.env && typeof entry.env.CLAUDE_CONFIG_DIR === 'string' && entry.env.CLAUDE_CONFIG_DIR) || path.join(os.homedir(), '.claude');
    return path.join(claudeProjectDirFor(path.join(root, 'projects'), entry.cwd, fs, `${id}.jsonl`), `${id}.jsonl`);
  }

  function allSessionIds(entry) {
    const out = [];
    const retired = Array.isArray(entry.retiredSessionIds) ? entry.retiredSessionIds : [];
    for (const id of [...retired, ...trackedSessionIds(entry)]) if (SESSION_ID_RE.test(id) && !out.includes(id)) out.push(id);
    return out;
  }

  function sleeperTurns(entry) {
    const sum = { ok: true, turns: 0, lastTurnTs: null, skipped: 0 };
    let tried = 0;
    let found = 0;
    for (const id of allSessionIds(entry)) {
      const file = claudeTranscriptFile(entry, id);
      if (!file) continue;
      tried++;
      const count = countTurns(file);
      if (!count.ok && count.reason === 'missing') continue;
      if (!count.ok) return count;
      found++;
      sum.turns += count.turns;
      sum.skipped += count.skipped;
      if (count.lastTurnTs) sum.lastTurnTs = count.lastTurnTs;
    }
    return tried && !found ? { ok: false, reason: 'missing' } : sum;
  }

  async function transcriptPage(tail, since, limit, after) {
    if (!tail.ok) return { ok: false, error: `transcript ${tail.reason}${tail.code ? ` (${tail.code})` : ''}`, reason: tail.reason };
    let page;
    try { page = sliceSince(tail.messages, since, limit, after); }
    catch (e) { return { ok: false, error: e.message }; }
    return { ok: true, ...page, ...tailMeta(tail), messages: await thumbPage(page.messages) };
  }

  async function destroyAssistant(name, entry) {
    const ids = allSessionIds(entry);
    const out = await manager.destroy(name);
    if (!out || !out.ok) return out;
    let unlinked = 0;
    let untracked = 0;
    if (entry.cwd) {
      for (const id of ids) {
        const file = claudeTranscriptFile(entry, id);
        if (!file) { untracked++; continue; }
        try { fs.unlinkSync(file); unlinked++; } catch {}
      }
    }
    try { fs.rmSync(path.join(REGISTRY_DIR, 'pending', name), { recursive: true, force: true }); } catch {}
    notifySessions();
    log.info('session', `destroy ${name} via peer (${unlinked} transcript(s), ${untracked} untracked)`);
    return { ok: true, name, destroyed: true, transcripts: unlinked, ...(untracked ? { untracked } : {}) };
  }

  let seatImport = null;
  function getSeatImport() {
    if (!seatImport) {
      seatImport = createSeatImport({
        root: REGISTRY_DIR,
        claudeProjects: path.join(os.homedir(), '.claude', 'projects'),
        reminders: getReminders ? getReminders() : null,
        log,
        refuseUnder: [
          REGISTRY_DIR,
          path.join(os.homedir(), '.claude'),
          getUserDataPath ? getUserDataPath() : null,
        ].filter(Boolean),
        hostLabel: SELF_LABEL,
      });
    }
    return seatImport;
  }

  function importNameTaken(name) {
    if (String(process.env.CLODEX_REMOTE_CREATE || '').trim() === 'template') return { ok: false, code: 403, error: 'import: this host accepts template creates only' };
    if (typeof name !== 'string' || !AGENT_NAME_RE.test(name)) {
      return { ok: false, error: `invalid name "${name}" — allowed [a-zA-Z0-9._-], 1-64 chars` };
    }
    if (isReservedSeatName(name)) return { ok: false, code: 400, error: reservedSeatError(name) };
    if (isReservedSenderName(name)) return { ok: false, code: 400, error: reservedSenderError(name) };
    if (manager.sessions.has(name) || getPersistence().get(name)) {
      return { ok: false, error: `name taken "${name}"` };
    }
    return { ok: true };
  }

  function importEnv(record, dropped) {
    const env = sanitizeFlat(record.env);
    if (!env.CLAUDE_CONFIG_DIR) return env;
    const label = typeof record.accountLabel === 'string' ? record.accountLabel : '';
    const accounts = getAccounts ? getAccounts() : null;
    let dir = null;
    if (label && accounts) { try { dir = accounts.configDirFor(label); } catch { dir = null; } }
    if (dir) env.CLAUDE_CONFIG_DIR = dir;
    else {
      delete env.CLAUDE_CONFIG_DIR;
      dropped.push(`account:${label || 'unknown'}`);
    }
    return env;
  }

  async function importCreate({ name, record, dropped } = {}) {
    const rec = record && typeof record === 'object' ? record : {};
    const taken = importNameTaken(name);
    if (!taken.ok) return taken;
    const out = (Array.isArray(dropped) ? dropped : []).filter((d) => d !== 'account');
    const dir = path.resolve(String(rec.cwd || '').replace(/^~(?=$|\/)/, os.homedir()));
    try { ensureDir(dir); }
    catch (e) { return { ok: false, error: `cannot create cwd "${dir}": ${e.message}` }; }
    const env = importEnv(rec, out);
    const envKeys = Object.keys(env).sort();
    if (typeof rec.createdAt === 'number') getPersistence().upsert({ name, createdAt: rec.createdAt });
    let made;
    try {
      made = await manager.create(
        name, rec.type, dir,
        rec.extraArgs || [],
        rec.sessionId || null,
        DEFAULT_WORKSPACE_ID,
        rec.systemPrompt || null,
        false,
        rec.proxy ?? null,
        rec.agents || [],
        rec.denyBuiltins || [],
        rec.disabledTools || [],
        rec.disabledSkills || [],
        rec.injectSkills || [],
        rec.systemPromptFile || null,
        rec.appendPromptFiles || [],
        [],
        withoutPrivilegedIntentsFor(Array.isArray(rec.intents) ? rec.intents : null),
        envKeys.length ? env : null,
        false,
        rec.noWire === true,
        Array.isArray(rec.plugins) ? rec.plugins : null,
        Array.isArray(rec.shellDeny) ? rec.shellDeny : null,
        typeof rec.fixFor === 'string' ? rec.fixFor : null,
        rec.io || 'pty',
        typeof rec.effort === 'string' ? rec.effort : null,
        Array.isArray(rec.protectCredentials) ? rec.protectCredentials : null,
        [],
      );
    } catch (e) {
      try { if (!manager.sessions.has(name)) getPersistence().remove(name); } catch {}
      log.error('session', `import create ${name} failed: ${e.message}`);
      return { ok: false, error: `spawn failed: ${e.message}` };
    }
    const seed = { name };
    if (Array.isArray(rec.sessionIds)) seed.sessionIds = rec.sessionIds;
    if (rec.keepWarmAlways === true) seed.keepWarmAlways = true;
    if (typeof rec.holdUntil === 'number' && rec.holdUntil > 0) seed.holdUntil = rec.holdUntil;
    if (rec.autoCompact === false) seed.autoCompact = false;
    if (Array.isArray(rec.digested)) seed.digested = rec.digested;
    seed.importedFrom = { peer: (rec.importedFrom && rec.importedFrom.peer) || null, at: Date.now() };
    getPersistence().upsert(seed);
    if (rec.label) getPersistence().setLabel(name, rec.label);
    if (rec.stripLevel === 1 || rec.stripLevel === 2) getPersistence().setStripLevel(name, rec.stripLevel);
    if (getRemoteServer()) { try { getRemoteServer().notifySessions(); } catch {} }
    log.info('session', `import ${name} (${rec.type}) @ ${dir} pid=${made.pid}`);
    return {
      ok: true, name: made.name, pid: made.pid, cwd: dir,
      sessionId: rec.sessionId || null, dropped: out,
    };
  }
  importCreate.check = importNameTaken;

  let startPending = null;
  let resyncWanted = false;
  let tokenRefreshWanted = false;
  let closed = false;

  function settleStart() {
    startPending = null;
    if (closed) return;
    if (tokenRefreshWanted) {
      tokenRefreshWanted = false;
      resyncWanted = false;
      refreshRemoteToken();
    } else if (resyncWanted) {
      resyncWanted = false;
      syncRemoteServer();
    }
  }

  function syncRemoteServer() {
    if (closed) return;
    if (startPending) { resyncWanted = true; return; }
    watchInbox();
    const s = getUiSettings().get();
    const envEnabled = process.env.CLODEX_REMOTE_ENABLE === '1';
    const enabled = s.remoteEnabled || envEnabled;
    const bindHost = process.env.CLODEX_REMOTE_HOST || '127.0.0.1';
    const remoteInsecure = process.env.CLODEX_REMOTE_INSECURE === '1';
    if (remoteInsecure) {
      log.error('remote', 'CLODEX_REMOTE_INSECURE=1 — the remote wire will serve with NO operator token on a non-loopback bind. This is insecure; set CLODEX_REMOTE_TOKEN and remove the flag.');
    }
    if (!enabled) {
      if (getRemoteServer()) { getRemoteServer().stop(); setRemoteServer(null); }
      setRemoteError(null);
      return;
    }
    let remoteToken;
    try {
      remoteToken = resolveRemoteToken(nodeSecret('CLODEX_REMOTE_TOKEN'), readRemoteEnvToken());
    } catch (e) {
      if (getRemoteServer()) { getRemoteServer().stop(); setRemoteServer(null); }
      const why = `not serving: ${(e && e.message) || e}`;
      setRemoteError(why);
      log.error('remote', why);
      return;
    }
    const blank = !remoteToken && blankWireSetting();
    if (blank) {
      if (getRemoteServer()) { getRemoteServer().stop(); setRemoteServer(null); }
      const why = `not serving: ${blank} is set but empty`;
      setRemoteError(why);
      log.warn('remote', why);
      return;
    }
    const { resolveRemoteBasePath } = require('./remote');
    const wantBasePath = resolveRemoteBasePath(s.remoteBasePath);
    if (getRemoteServer()
      && (getRemoteServer().port !== s.remotePort || getRemoteServer().basePath !== wantBasePath)) {
      getRemoteServer().stop();
      setRemoteServer(null);
    }
    const constructed = !getRemoteServer();
    if (constructed) {
      try { getSeatImport().sweep(); } catch (e) { log.error('seat-import', `sweep failed: ${e.message}`); }
      const { RemoteServer } = require('./remote');
      setRemoteServer(new RemoteServer({
        port: s.remotePort,
        host: bindHost,
        basePath: s.remoteBasePath,
        warn: (m) => log.error('remote', m),
        token: remoteToken,
        insecure: remoteInsecure,
        clodexHome: REGISTRY_DIR,
        suiteRunner: getSuiteRunner(),
        suiteRunnerError: () => suiteRunnerError,
        listTestjobs: suiteActivity,
        setTestjobSlots: setSuiteRunnerSlots,
        setTestjobExclusive: setSuiteRunnerExclusive,
        setTestjobBoxArgs: setSuiteRunnerBoxArgs,
        readTestjobOutput: suiteOutput,
        suiteDesk: suiteDesk || null,
        suiteToken: nodeSecret('CLODEX_SUITE_TOKEN'),
        pagePath: path.join(__dirname, 'renderer', 'remote.html'),
        notifications: (getNotifications && getNotifications()) || null,
        openRequests: openRequests || null,
        replyNote: (id, text, client = null) => manager.replyToNote(id, text, clientTag(client)),
        getAssistant: () => (typeof getOpAssistant === 'function' ? getOpAssistant() : null),
        // Agents AND bash: bash sessions are IPC-private (no registry/socket/who)
        // but ARE exposed on the peer surface for visibility/attach/control. The
        // wire payload carries sess.type so the viewer buckets bash like a local
        // bash row.
        getSessions: () =>
          Array.from(manager.sessions.values())
            .filter(sess => !sess._dead)
            .map(sessionRow),
        getSession: (name) => {
          const sess = manager.sessions.get(name);
          return sess && !sess._dead ? sessionRow(sess) : null;
        },
        listWorkspaces: () => getWorkspaces().list(),
        ...resourceCallbacks(),
        opClients: operatorClients,
        teamIdentity,
        opEvents: operatorEvents || null,
        opOps: operatorOps,
        resolveLead: (team) => { try { const m = loadManifest(team); return m && typeof m.lead === 'string' && m.lead ? m.lead : null; } catch { return null; } },
        deliverOperatorAct: (seat, text) => manager.deliverAsOperator(seat, text),
        permissionHolds: () => manager.permissionHoldRows(),
        permissionHoldTeams: (seat, roleOf) => manager.permissionHoldTeams(seat, roleOf),
        answerPermission: (seat, id, fingerprint, answer) => manager.operatorPermit(seat, id, fingerprint, answer),
        teamOfSeat,
        seatTeams,
        attentionOf: (name) => { const sess = manager.sessions.get(name); const a = sess && !sess._dead ? sess.needsAttention : null; return a && typeof a.kind === 'string' && a.kind ? a.kind : null; },
        opRecords: operatorRecords || null,
        opTeamReads: operatorTeamReads || null,
        startedAt: opStartedAt,
        packaged: !!isPackaged(),
        getTranscript: async (name, limit, since, after = null) => {
          const sess = manager.sessions.get(name);
          if (!sess || !sess.agentType) {
            const entry = getPersistence().get(name);
            if (!entry || entry.class !== 'assistant') return { ok: false, error: 'Session not found' };
            const files = allSessionIds(entry).map((id) => claudeTranscriptFile(entry, id)).filter(Boolean);
            return transcriptPage(tailMessages(files, { skipUnopened: true }), since, limit, after);
          }
          const linkPath = pathFor(REGISTRY_DIR, name, 'transcript');
          let jsonlPath;
          try { jsonlPath = fs.realpathSync(linkPath); }
          catch { return { ok: true, messages: [], olderOmitted: false, fileBytes: 0, bytesReturned: 0, skipped: 0 }; } // no transcript yet
          return transcriptPage(cachedTail(jsonlPath), since, limit, after);
        },
        send: async (name, text, images, client = null, awaitMs = 0, ref = null) => {
          let sess = manager.sessions.get(name);
          if (sess && !sess._dead && !sess.agentType) {
            return { ok: false, code: 409, error: `"${name}" is a ${sess.type || 'non-agent'} session — only agent sessions receive dms${sess.type === 'bash' ? ` (run a command in it with: exec ${name} <command>)` : ''}` };
          }
          if (!sess || sess._dead || sess._archived) {
            const entry = getPersistence().get(name);
            if (entry && entry.class === 'assistant') {
              if (Array.isArray(entry.sleep && entry.sleep.wakeOn) && !entry.sleep.wakeOn.includes('message')) return { ok: false, code: 409, error: `${name} is asleep and does not wake on messages` };
              log.info('session', `wake ${name} on dm via ${client || 'peer'}`);
              const w = await wakeOnce(name, 'message');
              if (!w || !w.ok) return { ok: false, code: w && w.code ? w.code : 503, error: (w && w.error) || 'wake failed', ...(w && w.retryAfterMs ? { retryAfterMs: w.retryAfterMs } : {}) };
              sess = manager.sessions.get(name);
              notifySessions();
            }
          }
          if (!sess || !sess.agentType || sess._dead) return { ok: false, error: 'Session not found' };
          const tag = clientTag(client);
          let onWrite = null;
          const armed = awaitMs > 0 && sess.io === 'stream'
            ? new Promise((r) => {
              const deadline = Date.now() + awaitMs;
              const unwritten = setTimeout(() => r(null), awaitMs);
              if (typeof unwritten.unref === 'function') unwritten.unref();
              onWrite = () => {
                clearTimeout(unwritten);
                const left = deadline - Date.now();
                r(left > 0 ? manager.awaitTurn(name, { timeoutMs: left }) : null);
              };
            })
            : null;
          try {
            if (typeof ref === 'string' && ref) manager._deliverMessage(name, 'user', text, 'dm', tag, onWrite, null, images && images.length ? images : null, null, ref);
            else if (images && images.length) manager._deliverMessage(name, 'user', text, 'dm', tag, onWrite, null, images);
            else if (onWrite) manager._deliverMessage(name, 'user', text, 'dm', tag, onWrite);
            else manager._deliverMessage(name, 'user', text, 'dm', ...(tag ? [tag] : []));
          } catch (e) {
            log.error('remote', `dm to ${name} failed: ${e.message}`);
            return { ok: false, code: 500, error: `delivery failed: ${e.message}` };
          }
          if (!armed) return awaitMs > 0 ? { ok: true, queued: true } : { ok: true };
          const turn = await armed;
          return turn ? { ok: true, turn } : { ok: true, queued: true };
        },
        restartApp: (opts) => {
          const why = restartUnavailable ? restartUnavailable() : null;
          if (why) {
            log.info('app', `restart requested remotely — refused: ${why}`);
            return { status: 409, body: { ok: false, error: why } };
          }
          return planRemoteRestart(opts, {
            fence: fenceSuiteRunner,
            fenced: () => suiteFenced,
            jobs: suiteRestartJobs,
            restart: () => restartClodex(),
            restartWhenIdle: (o) => (restartClodexWhenIdle || restartClodex)(o),
            log: (line) => log.info('app', line),
          });
        },
        restartUnavailable: restartUnavailable || null,
        createSession: async (body = {}) => {
          // Exec grants NEVER cross the wire (Decision 2) — strip any the client
          // sent before mapping (mirror of the setSessionArgs backstop), and force
          // execCommands [] into create() regardless. The renderer never sends them.
          const clientToken = body && body.client && typeof body.client === 'object' ? body.client.token : undefined;
          if (clientToken != null && !(typeof clientToken === 'string' && CLIENT_TOKEN_RE.test(clientToken))) return { ok: false, code: 400, error: 'bad client token' };
          const b = withoutExecGrants(body) || {};
          const name = String(b.name || '').trim();
          if (isReservedSeatName(name)) return { ok: false, code: 400, error: reservedSeatError(name) };
          const rawCwd = String(b.cwd || '').trim();
          const mode = String(process.env.CLODEX_REMOTE_CREATE || '').trim();
          if (mode === 'template' && !(typeof b.template === 'string' && b.template.trim())) return { ok: false, code: 403, error: 'create: this host accepts template creates only' };
          if (typeof b.template === 'string' && b.template.trim()) {
            const made = await spawnFromTemplate(name, b.template.trim(), rawCwd, mode);
            if (!made.ok) return made;
            const ignored = b.env && typeof b.env === 'object' && !Array.isArray(b.env) ? Object.keys(b.env).sort() : [];
            const answer = ignored.length
              ? { ...made, warnings: [...(made.warnings || []), `env in the request is ignored when a template is named: ${ignored.join(', ')}`] }
              : made;
            if (clientToken != null) return storeCreateToken(name, clientToken, answer);
            clearStaleClientToken(name);
            return answer;
          }
          if (typeof b.team === 'string' && b.team.trim()) {
            if (clientToken != null) return { ok: false, code: 400, error: 'client token: not accepted for a team-lead create' };
            return spawnTeamLead(name, b.team.trim());
          }
          const type = b.type;
          const t = (type === 'codex') ? 'codex' : (type === 'claude') ? 'claude' : (type === 'bash') ? 'bash' : null;
          if (!AGENT_NAME_RE.test(name)) {
            return { ok: false, error: `invalid name "${name}" — allowed [a-zA-Z0-9._-], 1-64 chars` };
          }
          if (!t) return { ok: false, error: `invalid type "${type}" — must be claude, codex, or bash` };
          if (manager.sessions.has(name) || getPersistence().get(name)) {
            return { ok: false, error: `name taken "${name}"` };
          }
          if (!rawCwd) return { ok: false, error: 'cwd required' };
          const dir = path.resolve(rawCwd.replace(/^~(?=$|\/)/, os.homedir()));
          try {
            ensureDir(dir); // create the cwd if absent — mirrors [agent:spawn]
          } catch (e) {
            return { ok: false, error: `cannot create cwd "${dir}": ${e.message}` };
          }
          const sessionEnv = sanitizeFlat(b.env);
          const sessionEnvKeys = Object.keys(sessionEnv).sort();
          try {
            const out = await manager.create(
              name, t, dir,
              b.extraArgs || [],
              b.resumeId || null,
              DEFAULT_WORKSPACE_ID,
              wirePromptBody(b.systemPromptBody),
              !!b.fork,
              typeof b.proxy === 'string' ? restoreProxy(b.proxy) : b.proxy ?? null,
              b.agents || [],
              b.denyBuiltins || [],
              b.disabledTools || [],
              b.disabledSkills || [],
              b.injectSkills || [],
              b.systemPromptFile || null,
              b.appendPromptFiles || [],
              [],              // execCommands — never cross the wire
              // Privileged intents (reboot) are stripped over the wire (Task 27):
              // a remote viewer isn't the box's local operator, so it can't grant a
              // box session an app-relaunch capability — mirror of the exec-grant
              // wire strip above. null passes through untouched.
              withoutPrivilegedIntentsFor(Array.isArray(b.intents) ? b.intents : null),
              // Session env (T46) — 19th positional. Already sanitized above; pass
              // null (not {}) when empty so create()'s conditional-omit persist and
              // no-scopes byte-identity both hold exactly as for a local spawn.
              sessionEnvKeys.length ? sessionEnv : null,
// mint=true: a peer spawn is a front door, never a restore — a remote adopt
// carries a resumeId and is still a mint. The axis is front-door-vs-restore,
// not resumeId: the frozen prompt baseline must regenerate, not be inherited.
              true,
            );
            // stripLevel isn't a create() param (it's a proxy-side override the
            // poller asserts once the session links) — seed it onto the entry after
            // create, EXPLICIT-only: the client is authoritative for a wire create,
            // so NO agentDefaults fallback (Decision 6). Absent key → no seed, box
            // behavior unchanged.
            if (b.stripLevel === 1 || b.stripLevel === 2) getPersistence().setStripLevel(name, b.stripLevel);
            pushReattach(name, { type: t, cwd: dir });
            const answer = {
              ok: true, name: out.name, type: out.type, pid: out.pid,
// Echo the env keys actually applied so a caller can detect a silent drop by
// an older box. Keys only, never values — this is a read/ack surface.
              envKeys: sessionEnvKeys,
              ...(out.warnings && out.warnings.length ? { warnings: out.warnings } : {}),
            };
            if (clientToken == null) clearStaleClientToken(name);
            const stored = clientToken != null ? storeCreateToken(name, clientToken, answer) : answer;
            if (getRemoteServer()) { try { getRemoteServer().notifySessions(); } catch {} }
            log.info('session', `create ${name} (${t}) via peer @ ${dir} pid=${out.pid}`);
            return stored;
          } catch (e) {
            log.error('session', `create ${name} via peer failed: ${e.message}`);
            return { ok: false, error: `spawn failed: ${e.message}` };
          }
        },
        seatImport: getSeatImport(),
        importCreate,
        nodeLogFile: getNodeLogFile ? () => getNodeLogFile() : null,
        getCatalogs: () => ({
          agents: getAgentLibrary().list(),
          prompts: getPromptLibrary().list(),
          skills: getSkillLibrary().list(),
          claudeTools: CLAUDE_TOOLS,
          proxyUrl: redactUrl(getUiSettings().get().proxyUrl),
          proxyUrlHasCredentials: hasUrlCredentials(getUiSettings().get().proxyUrl),
          proxyEnabled: getUiSettings().get().proxyEnabled,
        }),
        killSession: async (name) => {
          name = String(name || '').trim();
          const sess = manager.sessions.get(name);
          const entry = getPersistence().get(name);
          if (!sess && !entry) return { ok: false, error: `no such session "${name}"` };
          if (entry && entry.class === 'assistant') return destroyAssistant(name, entry);
          const r = await manager.destroy(name);
          if (r && r.ok === false) return r;
          notifySessions();
          log.info('session', `destroy ${name} via peer`);
          return { ok: true, name, ...(r && r.worktreeRemoved === false ? { worktreeRemoved: false, kept: true, path: r.path, error: r.error || r.why || null } : {}) };
        },
        listSleepers: () => getPersistence().list().filter(isSleeper).map(sleeperRow),
        getSleeper: (name) => {
          const entry = getPersistence().get(name);
          return isSleeper(entry) ? sleeperRow(entry) : null;
        },
        sleepSession: async (name) => {
          if (!getPersistence().get(name) && !manager.sessions.has(name)) return { ok: false, code: 404, error: 'Session not found' };
          const out = await manager.sleep(name, { reason: 'operator' });
          if (out && out.ok) notifySessions();
          return out;
        },
        wakeSession: async (name) => {
          if (!getPersistence().get(name) && !manager.sessions.has(name)) return { ok: false, code: 404, error: 'Session not found' };
          const out = await wakeOnce(name, 'operator');
          if (out && out.ok) notifySessions();
          return out;
        },
        ...(typeof getMemoryStore === 'function' ? { exportMemory, getProfile, setProfile, deleteProfile } : {}),
        setClientToken,
        restartSession: async (name, opts = {}) => {
          name = String(name || '').trim();
          const entry = getPersistence().get(name);
          const wsId = (entry && entry.workspaceId) || DEFAULT_WORKSPACE_ID;
          if (isAsleepAssistant(entry)) {
            const w = await wakeOnce(name, 'operator');
            if (!w || !w.ok) return { ok: false, code: w && w.code ? w.code : 503, error: (w && w.error) || 'wake failed', ...(w && w.retryAfterMs ? { retryAfterMs: w.retryAfterMs } : {}) };
            notifySessions();
            log.info('session', `restart ${name} via peer: woke the sleeping assistant`);
            return { ...w, io: 'stream' };
          }
          const cap = entry && entry.class === 'assistant' && entry.sleep && Number(entry.sleep.maxAwake) > 0 ? Number(entry.sleep.maxAwake) : 0;
          const full = cap ? await manager.makeAwakeRoom(entry.template || null, cap, name) : null;
          if (full) return full;
          let out;
          try { out = await restartSession(name, { fresh: !!(opts && opts.fresh) }, wsId); }
          finally { if (cap) manager.releaseAwakeRoom(entry.template || null, name); }
          pushRowAfterRestart(name, out, entry);
          if (out && out.ok && entry && entry.class === 'assistant') getPersistence().upsert({ name, awokeAt: Date.now() });
          if (out && out.ok) notifySessions();
          log.info('session', `restart ${name} via peer (${opts && opts.fresh ? 'fresh' : 'resume'})${out && out.ok ? '' : ` failed: ${out && out.error}`}`);
          return out;
        },
        getSessionArgs: (name) => {
          const base = readSessionArgs(name);
          if (!base || !base.ok) return base || { ok: false };
          // Exec payloads and session env are local-only (env values may be creds);
          // withoutLocalOnly is the one barrier dropping execCommands + env here.
          // Grant names cross the wire only via describeSession's execGrants.
          return argsProjection(base);
        },
        describeSession,
        setSessionArgs: async (name, patch) => {
          name = String(name || '').trim();
          const entry = getPersistence().get(name);
          const wsId = (entry && entry.workspaceId) || DEFAULT_WORKSPACE_ID;
// Backstop: a peer can never set the box's exec allowlist or session env —
// dropping both leaves each undefined = untouched by the resolver. Same for
// privileged intents on a requested allowlist (a plain intents edit still applies).
          const safePatch = withoutLocalOnly(patch || {});
          delete safePatch.noWire;
          if (Array.isArray(safePatch.intents)) safePatch.intents = withoutPrivilegedIntentsFor(safePatch.intents);
          if (Object.prototype.hasOwnProperty.call(safePatch, 'idleClear')) {
            const idleClear = safePatch.idleClear;
            delete safePatch.idleClear;
            if (idleClear !== null && !idleClearAfterMs(idleClear)) return { ok: false, error: `idleClear.afterMs must be a finite number of at least ${IDLE_CLEAR_MIN_MS}, or null to remove it` };
            if (!getPersistence().setIdleClear(name, idleClear)) return { ok: false, error: 'Session not found in persistence' };
            log.info('session', `setArgs ${name} via peer: idleClear ${idleClear ? idleClear.afterMs : 'off'}`);
            if (!Object.keys(safePatch).length) return { ok: true, restarted: false };
          }
          const out = await applySessionArgs(name, safePatch, wsId);
          pushRowAfterRestart(name, out, entry);
          if (out && out.ok && (out.restarted || out.modelSwitched) && getRemoteServer()) { try { getRemoteServer().notifySessions(); } catch {} }
          log.info('session', `setArgs ${name} via peer${out && out.ok ? (out.restarted ? ' (respawned)' : out.modelSwitched ? ' (model switched)' : '') : ` failed: ${out && out.error}`}`);
          return out;
        },
        getSkillCatalog: (name) => readSkillCatalog({ name }),
        setSessionSkills: (name, disabledSkills, injectSkills) => {
          name = String(name || '').trim();
          const out = applySessionSkills(name, disabledSkills, injectSkills);
          log.info('session', `setSkills ${name} via peer${out && out.ok ? '' : ` failed: ${out && out.error}`}`);
          return out;
        },
        deliverDm: ({ to, from, origin, body, urgent, ref, task }) => {
          manager._rememberDmOrigin(origin);
          // A bare `from` is a direct DM — qualify it with the origin that dialed us.
          // An already-qualified `from` (contains '@') is the terminal leg of a
          // relayed DM: the originating spoke's fully-qualified sender, carried
          // through unchanged (sacred). Use it as the senderTag directly so the
          // recipient's reply routes back to the TRUE origin, not the relay hub.
          const senderTag = from.includes('@') ? from : `${from}@${origin}`;
          const refKey = ref ? `w\n${origin}\n${from}\n${ref}` : null;
          const seen = refKey ? manager._dmRefRepeat(refKey) : null;
          if (seen) {
            log.info('peer', `dm ref ${ref} from ${senderTag} repeated — not redelivered`);
            return { ...seen.resp, duplicate: true };
          }
          if (task && task.kind === 'sandbox') return { ok: false, error: 'a sandbox envelope rides the claim path only' };
          if (task) {
            const t = manager._remoteTaskDone({ senderTag, origin, ticketId: task.id, report: body });
            const tresp = { ok: t.ok, delivered: t.ok, task: { id: task.id, reply: t.reply }, ...(t.ok ? {} : { error: t.reply }) };
            if (refKey && t.ok) manager._dmRefRemember(refKey, tresp);
            manager._broadcast('ipc-message', { type: 'task', from: senderTag, to: t.lead || 'board', body: `WIRE←${origin} task done ${task.id}: ${t.reply}` });
            return tresp;
          }
          const dmId = manager._dmCaptureInbound(from, senderTag, to, body, urgent === true);
          const r = dmId
            ? manager._gatedDeliver(to, senderTag, body, urgent === true, '', manager._dmOnWrite(dmId), { dmId })
            : manager._gatedDeliver(to, senderTag, body, urgent === true);
          manager._dmGateOutcome(dmId, r);
          manager._broadcast('ipc-message', { type: 'dm', ...(dmId ? {} : { unstored: true }), from: senderTag, to, body: `WIRE←${origin}: ${body}` });
          // The WIRE field stays `delivered` — it is the peer protocol and an older
          // Clodex on the far side reads exactly that key. Only the local return was
          // renamed to `queued` (it is a queue acceptance, not a write), so this is
          // the one place the two vocabularies meet. Do not "tidy" them into one.
          let resp;
          if (r.queued) resp = { ok: true, delivered: true };
          else if (r.parked) resp = { ok: true, parked: r.parked, ...(r.waiting ? { waiting: r.waiting } : {}) };
          else {
            const why = r.held || r.error || 'not delivered';
            log.info('peer', `dm from ${senderTag} to ${to} not delivered: ${why}`);
            resp = { ok: false, error: why };
          }
          if (refKey && resp.ok) manager._dmRefRemember(refKey, resp);
          return resp;
        },
        claimDms: (origin) => {
          const messages = claimOutbox(OUTBOX_DIR, origin, (file, reason) => log.warn('peer', `outbox claim by ${origin}: skipped ${file} — ${reason}`));
          if (messages.length) log.info('peer', `outbox claim by ${origin}: ${messages.length} message(s)`);
          return messages.map(({ dmId, ...m }) => {
            try { manager._dmOutcome(dmId, 'sent'); } catch {}
            return m;
          });
        },
        listDmOrigins: () => listOutboxOrigins(OUTBOX_DIR),
// Presence of this callback is what advertises the 'relay' cap in the hello.
        receiveRoster: ({ via, roster }) => {
          manager._setRelayRoster(via, roster);
          if (roster.some((e) => e && e.origin === via)) manager._rememberDmOrigin(via);
          const at = now();
          const prev = rosterLogged.get(via);
          rosterLogged.set(via, { count: roster.length, at });
          if (!prev || prev.count !== roster.length || at - prev.at > RELAY_ROSTER_TTL_MS) {
            log.info('peer', `relay roster from ${via}: ${roster.length} agent(s)`);
          }
        },
        ...offerCallbacks({ getBoxOffer, getOfferFacts, offerDirectory, dialers, getSuiteEngine: () => (closed ? null : getSuiteRunner()), onChange: () => manager._broadcast('offers-changed') }),
        // ---- Peer terminal (t219) ----
        // Spread, not four properties: the four are passed TOGETHER or not at
        // all, and `shell` in the hello is derived from wtermOpen's presence, so
        // splitting them would let a box advertise a terminal it cannot drive.
        ...wtermCallbacks(),
        // Deliberately OUTSIDE the bundle and never reconciled with the grant:
        // this is the seat indicator, and the moment it matters most is
        // revocation, when the streams close and the operator must watch the
        // marks go out. Wired into the grant, it would be nulled before the
        // final empty report and every seat would stay marked forever.
        onWtermStreams: (seats) => manager._broadcast('served-terminals', seats),
        hostLabel: SELF_LABEL,
        version: appVersion,
        srcDir: isPackaged() ? null : homeRelativize(__dirname, os.homedir()),
        voiceCapable: readVoiceCapabilityCached().capable,
        getWebInfo: typeof getWebInfo === 'function' ? getWebInfo : () => null,
        getWirescopeInfo: typeof getWirescopeInfo === 'function' ? getWirescopeInfo : () => null,
        getAttachInfo: (name) => {
          const sess = manager.sessions.get(name);
          if (!sess || sess._dead || !sess.pty) return { ok: false };
          return {
            ok: true,
            scrollback: Buffer.from(sess.scrollback || '', 'utf8'),
            cols: sess.pty.cols, rows: sess.pty.rows,
            telemetry: {
              proxy: peerProxyView(proxyPoller.snapshot(name)),
              ctx: sess.ctxInfo || null,
              files: { count: (sess.fileTouches || []).length },
            },
          };
        },
        sendInput: (name, data) => {
          const sess = manager.sessions.get(name);
          if (!sess || sess._dead) return { ok: false, error: 'Session not found' };
          if (sess.io === 'stream') return { ok: false, error: 'stream seat takes no raw input' };
          manager.write(name, data);
          return { ok: true };
        },
        resizePty: (name, cols, rows) => {
          const sess = manager.sessions.get(name);
          if (!sess || sess._dead) return { ok: false, error: 'Session not found' };
          manager.resize(name, cols, rows, 'peer-control');
          return { ok: true };
        },
        query: (name, kind, args) => {
          const sess = manager.sessions.get(name);
          const confineRemotePath = (target, requested) => {
            const p = String(requested || '');
            if (!p || !path.isAbsolute(p)) return { ok: false, code: 'outside', error: 'path must be absolute' };
            const durable = fs.existsSync(p) ? null : durableMessageCopyOf(p, path);
            const src = durable && fs.existsSync(durable) ? durable : p;
            const r = realpathNearest(fs, path, src);
            if (!r.ok) return { ok: false, code: 'unreadable', error: r.error };
            const secrets = nodeSecretReadDeny({ registryDir: REGISTRY_DIR, userDataPath: getUserDataPath ? getUserDataPath() : null, home: os.homedir(), fsImpl: fs });
            let native = null;
            if (fs.realpathSync && typeof fs.realpathSync.native === 'function') { try { native = fs.realpathSync.native(src); } catch { native = null; } }
            if ([path.resolve(p), src, r.real, native].some((at) => deniedRead(at, secrets))) {
              return { ok: false, code: 'outside', error: 'that file holds a node credential and is never served over the phone-access server' };
            }
            const roots = remoteReadRoots({ fs, path, REGISTRY_DIR, MSG_DIR, log, getWorkRoot, seatFolderSplit }, target, name);
            if (!roots.some((root) => r.real === root || r.real.startsWith(root + path.sep))) {
              return { ok: false, code: 'outside', error: 'path is outside what this seat may read over the phone-access server' };
            }
            try {
              if (fs.lstatSync(src).isSymbolicLink()) return { ok: false, code: 'not-a-file', error: 'Not a regular file' };
            } catch (e) {
              if (r.exists || !['ENOENT', 'ENOTDIR'].includes(e.code)) return { ok: false, code: 'unreadable', error: e.message };
            }
            if (!r.exists) {
              if (target.filedRing && target.filedRing.has(path.resolve(p))) {
                return { ok: false, code: 'gone', error: 'that file was filed for this seat but has since been removed' };
              }
              return { ok: false, code: 'not-found', error: 'no such file' };
            }
            return { ok: true, real: r.real, path: path.resolve(p) };
          };
          if (!sess || !sess.agentType || sess._dead) return { ok: false, error: 'no such session' };
          const a = args || {};
          switch (kind) {
            case 'ctx': {
              const snap = proxyPoller.snapshot(name);
              const caps = (snap && snap.capabilities) || {};
              return fetchProxyContext(name, { utilization: a.utilization !== false && !!(caps.context_utilization || caps.context_skills) });
            }
            case 'report': return fetchProxyReport(name, { detail: !!a.detail });
            case 'bust': return fetchProxyBust(name);
            case 'files': return fetchSessionFiles(name);
            case 'filePeek': {
              const c = confineRemotePath(sess, a.path);
              if (!c.ok) return c;
              const out = fetchFilePeek(c.real, { offset: a.offset, length: a.length, raw: a.raw === true });
              return out && out.ok ? { ...out, path: c.path } : out;
            }
            case 'fileDiff': {
              const c = confineRemotePath(sess, a.path);
              return c.ok ? fetchFileDiff(name, c.path) : c;
            }
            default: return { ok: false, error: `unknown query kind: ${kind}` };
          }
        },
        onControlChange: (name, holder) => {
          manager._sendToSession(name, 'session-peer-control', name, holder);
          manager._broadcast('ipc-message', {
            ts: Date.now(), from: holder || 'peer', to: name,
            kind: holder ? 'peer-control' : 'peer-release',
            body: holder ? `${holder} took control of ${name}` : `remote control of ${name} released`,
          });
          log.info('peer', holder ? `${holder} took control of ${name}` : `control of ${name} released`);
        },
      }));
    }
    // Reconciled on EVERY sync, not only at construct: the server outlives a
    // grant toggle, so a constructor-only wiring would leave the capability
    // frozen at whatever it was when the box started serving. The setter owns
    // the close-before-drop ordering.
    const wterm = wtermCallbacks();
    getRemoteServer().setWtermCallbacks(wterm.wtermOpen ? wterm : null);
    setRemoteError(null);
    const started = getRemoteServer();
    const run = started.start().then(() => {
      if (!constructed || !started.running) return;
      try {
        log.info('remote', `serving on ${bindHost}:${started.port}${started.basePath ? ` under ${started.basePath}` : ' with no prefix'}`);
      } catch {}
    }).catch((e) => {
      if (getRemoteServer() !== started) return;
      setRemoteError(e.message);
      setRemoteServer(null);
    });
    if (!constructed) return;
    startPending = run.then(settleStart).catch((e) => log.error('remote', `deferred sync failed: ${e.message}`));
  }

  // The four peer-terminal callbacks, or an all-null bundle when nothing grants
  // it. Returning nulls rather than omitting the keys keeps the shape constant
  // for the spread at construct; remote.js turns absence into a 501 and a
  // missing `shell` cap either way.
  //
  // The grant is re-read HERE on every call, so a revoked grant cannot be
  // outlived by a callback captured earlier. Belt to the setter's braces: the
  // reconcile drops the callbacks, and if one somehow survived, `granted()`
  // inside each closure refuses anyway.
  function wtermCallbacks() {
    const granted = () => shellCapGranted(getUiSettings().get());
    if (!granted()) return { wtermOpen: null, wtermInput: null, wtermResize: null, wtermClose: null };

    // A peer's terminal is the seat's OWN drawer shell in the window that owns
    // the seat, never a shell of its own. That is the shared-PTY ruling, and it
    // is what makes a remote shell visible — but only under a precondition the
    // ruling does not state and this file has to enforce: that the window
    // exists. `wtermOpen`'s windowForWorkspace check below is the line that
    // makes the sentence above true; without it the shell is real and the tab
    // it is supposed to be visible in is not.
    const wsFor = (seat) => {
      const sess = manager.sessions.get(seat);
      return sess ? sess.workspaceId : null;
    };
    const chip = (seat, kind, body) => {
      manager._broadcast('ipc-message', { ts: Date.now(), from: 'peer', to: seat, kind, body });
      log.info('peer', body);
    };

    return {
      wtermOpen: (seat, ctx) => {
        if (!granted()) return { ok: false, error: 'terminal sharing is not enabled on this box' };
        const w = getDrawerPtys && getDrawerPtys();
        // A host with drawer services off has no terminals to share. The peer
        // terminal INHERITS that refusal rather than building its own PTY —
        // routing around it would resurrect the hazard that gate exists for.
        // `code` picks the HTTP status remote.js answers with, and the status is
        // what the consumer reads: a config bit of this box is 501, a missing
        // seat is 404. Without it both arrive as 404 and the remote operator is
        // sent looking for a session that was never the problem.
        if (!w) return { ok: false, code: 'no-services', error: 'drawer terminals are unavailable on this box' };
        const ws = wsFor(seat);
        if (!ws) return { ok: false, code: 'no-seat', error: 'no such session' };
        // A session OUTLIVES its window (main.js's `closed` handler kills the
        // workspace's drawer PTYs and leaves the session), so a live session is
        // not evidence that anything is on screen. Spawning here would hand a
        // peer a fresh login shell in a workspace the operator has closed: the
        // mark is a sidebar row attribute, the row lives only in that
        // workspace's own window, and engine's `send` no-ops without one — so
        // the announcement lands nowhere and the heartbeat re-asserts it into
        // the void. With no windows open at all (normal on macOS, the app lives
        // in the tray) there is nothing on screen to see it.
        //
        // `no-seat` rather than a code of its own: from the consumer's side a
        // seat whose window is closed is unreachable in the same way a missing
        // one is, and a distinct code would invite a retry loop against a state
        // only the local operator can change.
        if (!manager.windowForWorkspace(ws)) return { ok: false, code: 'no-seat', error: 'no such session' };
        const out = w.spawn(ws, seat, {});
        if (!out || !out.ok) return out || { ok: false, error: 'could not open a terminal' };
        // Never silent — but a flaky tunnel reconnects the SAME viewer to the
        // SAME shell every few seconds, and an ops log that says "a peer opened
        // your terminal" twelve times a minute is one the operator stops
        // reading, which costs exactly the property this row exists for. Both
        // halves have to be true to call it a reconnect: `out.fresh === false`
        // says the shell was already running (a resumed one is not a new
        // exposure), and `ctx.attached` says a stream was still watching it at
        // the moment this one arrived. A reconnect after a real detach is a new
        // remote party and still announces.
        const reconnect = out.fresh === false && !!(ctx && ctx.attached);
        if (!reconnect) chip(seat, 'peer-terminal-open', `a peer opened the terminal for ${seat}`);
        return { ok: true, scrollback: Buffer.from(out.scrollback || '', 'utf8'), cols: out.cols, rows: out.rows };
      },
      wtermInput: (seat, data) => {
        if (!granted()) return { ok: false, error: 'terminal sharing is not enabled on this box' };
        const w = getDrawerPtys && getDrawerPtys();
        const ws = wsFor(seat);
        if (!w || !ws) return { ok: false, error: 'no such session' };
        return w.write(ws, seat, data) ? { ok: true } : { ok: false, error: 'no terminal for that seat' };
      },
      wtermResize: (seat, cols, rows) => {
        if (!granted()) return { ok: false, error: 'terminal sharing is not enabled on this box' };
        const w = getDrawerPtys && getDrawerPtys();
        const ws = wsFor(seat);
        if (!w || !ws) return { ok: false, error: 'no such session' };
        return w.resize(ws, seat, cols, rows) ? { ok: true } : { ok: false, error: 'no terminal for that seat' };
      },
      // Detach only. The shell stays: it is the local operator's, their tab is
      // showing it, and a remote party closing its view must not close their
      // terminal.
      wtermClose: (seat) => {
        chip(seat, 'peer-terminal-close', `a peer closed its view of the terminal for ${seat}`);
        return { ok: true };
      },
    };
  }

  // The RemoteServer reads its operator token only at construct, so a token
  // change (remote:setToken) must tear down any live server before reconciling:
  // the token is not among the fields syncRemoteServer's own stop/start
  // compares.
  function refreshRemoteToken() {
    if (closed) return;
    if (startPending) { tokenRefreshWanted = true; return; }
    if (getRemoteServer()) { getRemoteServer().stop(); setRemoteServer(null); }
    syncRemoteServer();
  }

  let suiteRunner;
  let suiteRunnerError = null;
  let liveSetting = null;
  let drainPending = false;
  let suiteFenced = false;
  function getSuiteRunner() {
    if (suiteRunner !== undefined) return suiteRunner;
    suiteRunner = null;
    const setting = getUiSettings().get().suiteRunner;
    liveSetting = JSON.stringify(setting || null);
    const opts = suiteRunnerOptions(process.env, REGISTRY_DIR, { setting });
    if (!opts) return null;
    const started = startRunner(opts, { log, onActivity: () => refreshActivity() });
    suiteRunner = started.runner;
    suiteRunnerError = started.error;
    if (suiteFenced && suiteRunner && typeof suiteRunner.fence === 'function') suiteRunner.fence(true);
    refreshActivity();
    return suiteRunner;
  }

  function fenceSuiteRunner(on) {
    suiteFenced = !!on;
    const runner = closed ? null : suiteRunner;
    if (runner && typeof runner.fence === 'function') runner.fence(suiteFenced);
    return suiteFenced;
  }

  function suiteRestartJobs() {
    if (!suiteRunnerBusy()) return [];
    const snap = activitySnap;
    const jobs = snap ? [...(snap.running || []), ...(snap.waiting || [])] : [];
    if (!jobs.length) {
      refreshActivity();
      return [{ id: null, team: null }];
    }
    return jobs.map((j) => ({ id: j.id, team: j.team || null, ticket: j.ticket || null, kind: j.kind || null }));
  }

  let activitySnap = null;
  function refreshActivity() {
    const runner = suiteRunner;
    if (!runner || typeof runner.activity !== 'function') return;
    runner.activity().then((snap) => {
      if (suiteRunner !== runner) return;
      activitySnap = snap;
      onSuiteActivity();
    }, (e) => log.warn('suite-runner', `activity snapshot failed: ${e.message}`));
  }

  function dropActivity() {
    activitySnap = null;
    onSuiteActivity();
  }

  function suiteRunnerWanted() {
    return !!suiteRunnerOptions(process.env, REGISTRY_DIR, { setting: getUiSettings().get().suiteRunner });
  }

  function suiteActivityNow() {
    return { enabled: suiteRunnerWanted(), snapshot: suiteRunner ? activitySnap : null };
  }

  async function suiteActivity() {
    const runner = closed ? null : suiteRunner;
    return { enabled: suiteRunnerWanted(), snapshot: runner && typeof runner.activity === 'function' ? await runner.activity() : null, picks: ledgerPicks(path.join(REGISTRY_DIR, 'logs', 'suite-runs.jsonl')) };
  }

  async function suiteOutput(id, opts = {}) {
    const runner = closed ? null : suiteRunner;
    if (!runner || typeof runner.readOutput !== 'function') return { ok: false, status: 501, error: 'the test runner is off' };
    const { stream, offset, length } = opts || {};
    return runner.readOutput(String(id), { stream, offset: offset == null ? null : offset, length });
  }

  function suiteRunnerState() {
    const s = getUiSettings().get();
    const wanted = !!suiteRunnerOptions(process.env, REGISTRY_DIR, { setting: s.suiteRunner });
    const remoteOn = !!s.remoteEnabled || process.env.CLODEX_REMOTE_ENABLE === '1';
    const base = s.suiteRunner || { isolation: 'user', work: null };
    const inEffect = suiteRunnerOptions(process.env, REGISTRY_DIR, { setting: { ...base, enabled: true } });
    const defaults = suiteRunnerOptions({}, REGISTRY_DIR, { setting: { enabled: true, isolation: 'user', work: null } });
    let status = 'off';
    if (wanted && suiteRunner) status = 'running';
    else if (wanted && suiteRunnerError) status = 'failed';
    else if (wanted && !remoteOn) status = 'pull-only';
    else if (wanted) status = 'starting';
    return {
      setting: s.suiteRunner || null,
      forced: suiteRunnerForced(process.env),
      effective: { isolation: inEffect.isolation, work: inEffect.work, boxImage: inEffect.boxImage, laneMaxMinutes: inEffect.laneMaxMinutes ?? 90 },
      defaultWork: defaults.work,
      remoteEnabled: remoteOn,
      status,
      error: status === 'failed' ? suiteRunnerError : null,
      pending: drainPending,
      runningJobs: suiteRunner && typeof suiteRunner.activeCount === 'function' ? suiteRunner.activeCount() : 0,
    };
  }

  function suiteRunnerBusy() {
    return !!(suiteRunner && typeof suiteRunner.busy === 'function' && suiteRunner.busy());
  }

  function reloadSuiteRunner() {
    if (closed) return;
    if (suiteRunner) suiteRunner.close();
    suiteRunner = undefined;
    suiteRunnerError = null;
    drainPending = false;
    dropActivity();
    refreshRemoteToken();
  }

  function applySuiteRunner() {
    if (closed) return { pending: false, running: 0 };
    const runner = suiteRunner;
    if (drainPending && JSON.stringify(getUiSettings().get().suiteRunner || null) === liveSetting) {
      drainPending = false;
      runner.drain(null);
      refreshActivity();
      return { pending: false, running: 0 };
    }
    const running = runner && typeof runner.drain === 'function' ? runner.drain(() => {
      if (closed || suiteRunner !== runner || !drainPending) return;
      log.info('remote', 'test runner setting applied after drain');
      reloadSuiteRunner();
    }) : 0;
    if (running) {
      drainPending = true;
      refreshActivity();
      return { pending: true, running };
    }
    reloadSuiteRunner();
    return { pending: false, running: 0 };
  }

  function setSuiteRunnerSlots(slots) {
    const refusal = suiteSlotsRefusal(slots);
    if (refusal) return { ok: false, status: 400, error: refusal };
    const store = getUiSettings();
    const cur = store.get().suiteRunner;
    if (!cur) return { ok: false, status: 409, error: 'this node has no test runner setting' };
    if (!suiteRunnerOptions(process.env, REGISTRY_DIR, { setting: cur })) return { ok: false, status: 409, error: 'the test runner is off on this node' };
    const next = sanitizeSuiteRunner({ ...cur, slots });
    if (JSON.stringify(next) === JSON.stringify(cur)) {
      const running = drainPending && suiteRunner && typeof suiteRunner.activeCount === 'function' ? suiteRunner.activeCount() : 0;
      return { ok: true, slots, applied: drainPending ? 'after-drain' : 'now', running };
    }
    store.set({ suiteRunner: next });
    const applied = applySuiteRunner();
    log.info('remote', applied.pending
      ? `test runner slots set to ${slots}, applies when ${applied.running} running job(s) finish`
      : `test runner slots set to ${slots}`);
    return { ok: true, slots, applied: applied.pending ? 'after-drain' : 'now', running: applied.running };
  }

  function setSuiteRunnerExclusive(exclusive) {
    if (exclusive !== 'honour' && exclusive !== 'ignore') return { ok: false, status: 400, error: 'exclusive must be honour or ignore' };
    const store = getUiSettings();
    const cur = store.get().suiteRunner;
    if (!cur) return { ok: false, status: 409, error: 'this node has no test runner setting' };
    if (!suiteRunnerOptions(process.env, REGISTRY_DIR, { setting: cur })) return { ok: false, status: 409, error: 'the test runner is off on this node' };
    const next = sanitizeSuiteRunner({ ...cur, exclusive });
    if (JSON.stringify(next) === JSON.stringify(cur)) {
      const running = drainPending && suiteRunner && typeof suiteRunner.activeCount === 'function' ? suiteRunner.activeCount() : 0;
      return { ok: true, exclusive, applied: drainPending ? 'after-drain' : 'now', running };
    }
    store.set({ suiteRunner: next });
    const applied = applySuiteRunner();
    log.info('remote', applied.pending
      ? `test runner exclusive requests set to ${exclusive}, applies when ${applied.running} running job(s) finish`
      : `test runner exclusive requests set to ${exclusive}`);
    return { ok: true, exclusive, applied: applied.pending ? 'after-drain' : 'now', running: applied.running };
  }

  function setSuiteRunnerBoxArgs(body) {
    const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    if (b.boxArgs === undefined && b.boxArgsLabel === undefined) return { ok: false, status: 400, error: 'name boxArgs (a list) or boxArgsLabel' };
    const why = (b.boxArgs !== undefined && boxArgsRefusal(b.boxArgs)) || (b.boxArgsLabel !== undefined && boxArgsLabelRefusal(b.boxArgsLabel));
    if (why) return { ok: false, status: 400, error: why };
    const store = getUiSettings();
    const cur = store.get().suiteRunner;
    if (!cur) return { ok: false, status: 409, error: 'this node has no test runner setting' };
    if (!suiteRunnerOptions(process.env, REGISTRY_DIR, { setting: cur })) return { ok: false, status: 409, error: 'the test runner is off on this node' };
    const next = sanitizeSuiteRunner({
      ...cur, ...(b.boxArgs !== undefined ? { boxArgs: b.boxArgs } : {}), ...(b.boxArgsLabel !== undefined ? { boxArgsLabel: b.boxArgsLabel } : {}),
    });
    const custom = boxCustom(next.boxArgs || [], next.boxArgsLabel || null);
    const answer = { ok: true, count: (next.boxArgs || []).length, custom };
    if (JSON.stringify(next) === JSON.stringify(cur)) {
      const running = drainPending && suiteRunner && typeof suiteRunner.activeCount === 'function' ? suiteRunner.activeCount() : 0;
      return { ...answer, applied: drainPending ? 'after-drain' : 'now', running };
    }
    store.set({ suiteRunner: next });
    const applied = applySuiteRunner();
    const what = custom ? `${answer.count} box option(s) (${customName(custom)})` : 'no box options';
    log.info('remote', applied.pending ? `test runner set to ${what}, applies when ${applied.running} running job(s) finish` : `test runner set to ${what}`);
    return { ...answer, applied: applied.pending ? 'after-drain' : 'now', running: applied.running };
  }

  function shutdownRemoteServer() {
    closed = true;
    if (suiteRunner) suiteRunner.close();
    activitySnap = null;
    resyncWanted = false;
    tokenRefreshWanted = false;
    if (getRemoteServer()) { getRemoteServer().stop(); setRemoteServer(null); }
  }

  return {
    syncRemoteServer, refreshRemoteToken, shutdownRemoteServer, suiteRunnerState, suiteRunnerBusy, reloadSuiteRunner, applySuiteRunner, setSuiteRunnerSlots, setSuiteRunnerExclusive, setSuiteRunnerBoxArgs,
    suiteActivity, suiteActivityNow, refreshSuiteActivity: refreshActivity, suiteOutput, fenceSuiteRunner, suiteRestartJobs,
    getSuiteEngine:() => (closed ? null : getSuiteRunner()),
  };
}

module.exports = { createRemoteWiring, suiteRunnerOptions, suiteRunnerForced, suiteSlotsRefusal, startSuiteRunner, offerCallbacks };
