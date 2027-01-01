
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { ensureDir, atomicWriteFileSync } = require('./fs-util');
const { createStoreJson, movedAsideAt } = require('./store-json');
const { envKeyError } = require('./env-scopes');
const { loadEnvDefaults, planEnvSeed } = require('./env-defaults');
const { parseAgentFrontmatter, BUILTIN_AGENTS } = require('./agents-util');
const { parseSkillFrontmatter } = require('./skills-util');
const { idleClearAfterMs } = require('./assistant-sleep');
const { sanitizeAutoClear, sanitizeClearAge, bodyAgeFromRaw, sanitizeSessionAge } = require('./wirescope-auto-clear');
// The CLI's own context validator, entered by its PUBLIC door (validateEntry).
// Reused rather than re-implemented so a peer's typed cloud transport and a CLI
// context can never drift into two different ideas of a valid ssm block. The
// app may require cli/ because cli/ SHIPS (build.files, t32 step 0); the reverse
// direction stays forbidden — cli/ is a leaf and never requires an app file.
const { validateEntry } = require('./cli/src/contexts');
const { DOCK_SPLIT_MIN, DOCK_SPLIT_MAX } = require('./renderer/lib/split');
const { visibleTo } = require('./scope-util');
const { clampSidebarWidth } = require('./sidebar-width');
const { sanitizeCtxThresholds } = require('./ctx-reminder');
const { confineOrThrow } = require('./path-confine');
const { redactUrl, shownLabel, hasUrlCredentials } = require('./url-credentials');
const { validateMcpEntry, mcpNameError, secretRefs } = require('./mcp-plan');
const { resolveWirescopePort, resolveRemotePort, resolveProxyUrl } = require('./service-ports');
const { coerceRemoteBasePath, resolveRemoteBasePathSetting } = require('./remote');
const {
  DEFAULT_WORKSPACE_ID, AGENT_NAME_RE, THEME_KEYS,
  CLAUDE_TOOLS, DEFAULT_TOOL_DENY_FLOOR, DEFAULT_SKILL_DENY_FLOOR, DEFAULT_BUILTIN_DENY_FLOOR,
} = require('./catalogs');
const { deferredSkillDeny, isSkillDenyDirective } = require('./skills-off');
const { seatDirFor } = require('./clodex-paths');
const { seatLayoutActive } = require('./seat-layout');
const { migrateLivingAllowlist } = require('./intent-catalog');
const { VOICE_MODES } = require('./voice-settings');
const { sanitizeBoxOffer } = require('./box-offer');
const { sanitizeAccountAuto } = require('./account-shadow');
const { boxArgsRefusal, boxArgsLabelRefusal } = require('./box-args');

const SUITE_RUNNER_KEYS = ['enabled', 'isolation', 'work'];
const BOX_IMAGE_RE = /^sha256:[0-9a-f]{64}$/;
const SUITE_RUNNER_OPTIONAL = ['boxImage', 'slots', 'shares', 'buildBoxes', 'exclusive', 'boxArgs', 'boxArgsLabel', 'laneMaxMinutes'];
const MAX_SUITE_SLOTS = 4;
const LANE_MAX_MINUTES = 240;
const LANE_DEFAULT_MINUTES = 90;
const MAX_SUITE_SHARES = 8;
const SHARE_NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const SHARE_VERSION_RE = /^[A-Za-z0-9._-]{1,64}$/;

function suiteSlots(v) {
  return Number.isInteger(v) ? Math.min(MAX_SUITE_SLOTS, Math.max(1, v)) : 1;
}

function suiteShares(v) {
  if (!Array.isArray(v) || !v.length || v.length > MAX_SUITE_SHARES) return null;
  const names = new Set();
  const out = [];
  for (const row of v) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    if (Object.keys(row).length !== 3 || !['name', 'path', 'version'].every((k) => k in row)) return null;
    if (typeof row.name !== 'string' || !SHARE_NAME_RE.test(row.name) || names.has(row.name)) return null;
    if (typeof row.version !== 'string' || !SHARE_VERSION_RE.test(row.version)) return null;
    if (typeof row.path !== 'string' || row.path.length > 1024 || !path.isAbsolute(row.path) || row.path.includes('\0')) return null;
    if (row.path.split(/[\\/]/).includes('..')) return null;
    names.add(row.name);
    out.push({ name: row.name, path: row.path, version: row.version });
  }
  return out;
}

function sanitizeSuiteRunner(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const keys = Object.keys(v).filter((k) => !SUITE_RUNNER_OPTIONAL.includes(k));
  if (keys.length !== SUITE_RUNNER_KEYS.length || !keys.every((k) => SUITE_RUNNER_KEYS.includes(k))) return null;
  if (v.boxImage != null && (typeof v.boxImage !== 'string' || !BOX_IMAGE_RE.test(v.boxImage))) return null;
  if (typeof v.enabled !== 'boolean') return null;
  if (v.isolation !== 'user' && v.isolation !== 'none') return null;
  if (v.work !== null) {
    if (typeof v.work !== 'string' || v.work.length > 1024 || !path.isAbsolute(v.work)) return null;
    if (v.work.split(/[\\/]/).includes('..')) return null;
  }
  if (v.boxArgs != null && boxArgsRefusal(v.boxArgs)) return null;
  if (boxArgsLabelRefusal(v.boxArgsLabel)) return null;
  if (v.laneMaxMinutes != null && !(Number.isInteger(v.laneMaxMinutes) && v.laneMaxMinutes >= 0 && v.laneMaxMinutes <= LANE_MAX_MINUTES)) return null;
  const slots = suiteSlots(v.slots);
  const shares = suiteShares(v.shares);
  return {
    enabled: v.enabled, isolation: v.isolation, work: v.work, ...(v.boxImage ? { boxImage: v.boxImage } : {}), ...(slots > 1 ? { slots } : {}), ...(shares ? { shares } : {}),
    ...(v.buildBoxes === true ? { buildBoxes: true } : {}),
    ...(v.exclusive === 'ignore' ? { exclusive: 'ignore' } : {}),
    ...(Array.isArray(v.boxArgs) && v.boxArgs.length ? { boxArgs: [...v.boxArgs] } : {}),
    ...(v.boxArgsLabel ? { boxArgsLabel: v.boxArgsLabel } : {}),
    ...(v.laneMaxMinutes != null && v.laneMaxMinutes !== LANE_DEFAULT_MINUTES ? { laneMaxMinutes: v.laneMaxMinutes } : {}),
  };
}

const IDLE_PAUSE_HOURS_DEFAULT = 48;
const IDLE_PAUSE_HOURS_MAX = 24 * 365;
const IDLE_PAUSE_DECLINED_MAX = 1000;

function sanitizeIdlePauseHours(v) {
  return Number.isInteger(v) && v >= 0 && v <= IDLE_PAUSE_HOURS_MAX ? v : IDLE_PAUSE_HOURS_DEFAULT;
}

const PARK_WAKE_HOURS_MAX = 48;
const { sanitizeRetainDays, DM_RETAIN_DAYS_DEFAULT } = require('./dm-store');

function sanitizeParkWakeHours(v) {
  return Number.isInteger(v) && v >= 1 && v <= PARK_WAKE_HOURS_MAX ? v : 0;
}

function sanitizeDmStore(v) {
  return { retainDays: sanitizeRetainDays(v && typeof v === 'object' ? v.retainDays : undefined) };
}

function sanitizeIdlePauseDeclined(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || !Number.isFinite(v.at) || !Array.isArray(v.names)) return null;
  const names = v.names.filter((n) => typeof n === 'string' && /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/.test(n));
  return { at: v.at, names: names.slice(0, IDLE_PAUSE_DECLINED_MAX) };
}

function execRowOf(name, obj) {
  return {
    name,
    argv: Array.isArray(obj.argv) ? obj.argv : [],
    cwd: typeof obj.cwd === 'string' ? obj.cwd : '',
    description: typeof obj.description === 'string' ? obj.description : '',
    inProcess: typeof obj.inProcess === 'string' ? obj.inProcess : '',
    ...(obj.proposal === true ? { proposal: true } : {}),
    file: `${name}.json`,
  };
}

const PROMPT_KINDS = ['system', 'append'];
const MISFIRE_KINDS = Object.freeze(['unclosed-body', 'empty-body', 'disabled', 'schema', 'exec-refused', 'bounce', 'truncated-head']);
const MISFIRE_KEEP = 5000;
const MISFIRE_PRUNE_AT = 6000;
const MISFIRE_DETAIL_MAX = 200;
const SESSION_IDS_CAP = 20;
const PROMPT_NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/; // mirrors session/agent name rule

const DEFAULT_SANDBOX_CONFIG = {
  workDir: null,
  webPort: 7810,
  wirescopePort: 7811,
  wirePort: 7820,
  autoStart: false,
  image: null,
  ref: null,
  mounts: [],
  ports: [],
  limits: { cpus: null, memory: null, pids: null, shmSize: null },
  platform: null,
  relay: false,
  bootstrap: { packages: [], setup: '', start: '' },
  bootstrapHistory: [],
};

const SANDBOX_PLATFORMS = ['linux/amd64', 'linux/arm64'];
const SANDBOX_PORT_PROTOS = ['tcp', 'http', 'https'];

const BOX_REF_RE = /^[A-Za-z0-9._/-]{1,128}$/;

// A managed box's id is gated to the docker-compose PROJECT-name charset
// (lowercase, digits, dash/underscore) — sandbox.js pins the box's compose project
// off its id, and project names disallow dots/uppercase. Uniform: creation AND the
// sanitizer both enforce this, so no id that would collide two boxes onto one
// project can ever persist (M6b P2).
const BOX_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// Reserved box ids — mirrors sandbox.js RESERVED_BOX_IDS. 'host' is the New Session
// placement selector's Mac value; a persisted box with that id would shadow it, so
// the sanitizer drops it too (creation already rejects it). M6b P3.
const RESERVED_BOX_IDS = new Set(['host']);

// Adding a key here is not enough — several hand-maintained lists repeat it,
// unchecked. Always `uiSettings._load`, or the persisted value is dropped on
// every read, including the one `set` merges onto, so the next unrelated save
// erases it; always `uiSettings.set`, or the key is unwritable and every save
// reverts it. Only if the renderer reads it via `getSettings`: the
// `settings:get` whitelist in ipc-handlers.js, where an omission arrives as
// undefined and reads as off. Only if Preferences' Save writes it: both halves
// of `openPrefs`.
const DEFAULT_UI_SETTINGS = {
  statusline: {
    claude: ['model', 'context', 'cost', 'cwd'],
    claudeCommand: '',
    codex: ['context-used', 'model-name', 'project-root', 'git-branch', 'five-hour-limit', 'current-dir'],
  },
  proxyEnabled: true,
  proxyUrl: 'http://127.0.0.1:7800',
  lastCustomProxyUrl: '',
  wirescopeDir: '',
  wirescopePort: 7800,
  wirescopeAutoClear: true,
  wirescopeBodyAge: '7d',
  wirescopeSessionAge: '90d',
  compactOnResume: false,
  // Operator overrides only. Empty by design: the shipped thresholds live in
  // ctx-reminder.js beside the decision, and copying them here would give the
  // same number two homes that drift. An empty map means "ship what the module
  // says", which is also what every settings file written before this key
  // existed resolves to.
  ctxReminderThresholds: {},
  memoryWatch: true,
  contextHints: false,
  semanticHints: false,
  selectionHints: false,
  voiceSubmit: false,
  voiceSubmitPhrase: 'over and out',
  speakReplies: false,
  // A NAME, never a variant: `say -v Daniel` resolves to whichever Daniel is
  // installed, so the free enhanced download upgrades the speech with no code
  // change. Daniel (en_GB) because it was the clearest across a room in the
  // operator's listening test — clarity is the criterion, not warmth.
  speakVoice: 'Daniel',
  // Words per minute. 210, not `say`'s ~175: the operator listened to 175, 210
  // and 240 and picked this one — 175 dragged, 240 was rushed.
  speakRate: 210,
  // New installs get the capability WITHOUT the firehose. Existing ones never
  // reach this value for this key — sanitizeTerminalReports resolves an absent
  // key to 'off' rather than falling through to the default.
  terminalReports: 'asked',
  terminalRemote: 'off',
  spillTickets: true,
  spillMessages: true,
  spillProse: true,
  defaultSessionMode: 'optimized',
  discoverOnStartup: false,
  messagesMovedHint: false,
  recentCwds: [],
  recentCwdsByWorkspace: {},
  theme: 'midnight',
  terminalWebgl: false,
  transcriptPane: true,
  transcriptPaneMode: 'conversation',
  showThinking: true,
  sidebarWidth: 220,
  sidebarFolded: false,
  sidePaneWidth: null,
  dockSplit: null,
  remoteEnabled: false,
  remotePort: 7900,
  remoteBasePath: '',
  // Serve peer terminals. Unlike terminalReports there is no second door: the
  // absent-key answer below is the migration's `false`, so a new install and a
  // settings file without the key agree by construction.
  peerShellEnabled: false,
  boxOffer: null,
  suiteRunner: null,
  accountAuto: { mode: 'off', pool: [] },
  idlePauseHours: IDLE_PAUSE_HOURS_DEFAULT,
  idlePauseDeclined: null,
  idlePauseAuto: false,
  parkWakeHours: 0,
  dmStore: { retainDays: DM_RETAIN_DAYS_DEFAULT },
  peers: [],
  // Auto-reattach of peer tabs across app restarts: { [peerId]: [name, ...] }.
  // Kept OUTSIDE the peers array on purpose — the prefs dialog rebuilds that
  // array via collectPeers/sanitizePeers and would clobber any extra fields.
  // Written by the peer:attach / peer:detach handlers, pruned by syncPeerManager.
  peerAttached: {},
  peerVisible: {},
  peerControlled: {},
  peerWebOpen: {},
  boxes: [{ id: 'sandbox', label: 'sandbox', config: { ...DEFAULT_SANDBOX_CONFIG } }],
  lastRebootAt: 0,
  hostHoldFreeAt: 0,
  pendingRebootNotice: null,
  plugins: {},
};

function sanitizeSidePaneWidth(px) {
  return Number.isInteger(px) && px >= 320 && px <= 10000 ? px : null;
}

function sanitizeDockSplit(f) {
  return typeof f === 'number' && f >= DOCK_SPLIT_MIN && f <= DOCK_SPLIT_MAX ? f : null;
}

function sanitizeRecentCwdsByWorkspace(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return Object.fromEntries(Object.entries(raw)
    .filter(([, list]) => Array.isArray(list))
    .map(([wsId, list]) => [wsId, list.filter((c) => typeof c === 'string').slice(0, 12)]));
}

// Every read of a default that a caller could MUTATE goes through here. `get()`
// hands its result to callers that edit it in place (the prefs dialog collects a
// settings object, edits, and writes it back), so handing out the module
// singleton or one of its nested arrays lets one caller's edit become the
// process-wide default for every later read — including reads by code that never
// touched settings. Pure JSON data, so the round-trip is the whole clone.
function defaultUiSettings() { return JSON.parse(JSON.stringify(DEFAULT_UI_SETTINGS)); }

// Shape-only. A non-object returns null, not {}: `set` keeps the current bag on
// null, so collapsing here would let one bad write wipe every plugin's settings.
// Non-string entries in `enabled` are dropped rather than
// coerced: an id is matched by exact string equality downstream, so a coerced
// one would silently never match.
function sanitizePlugins(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = { ...raw };
  if ('enabled' in out) {
    out.enabled = Array.isArray(out.enabled) ? out.enabled.filter((x) => typeof x === 'string') : [];
  }
  return out;
}

// `prior` is the CURRENT peers array: an entry that OMITS `token` carries the
// prior token forward by id — the Peers dialog round-trips `hasToken` only, so a
// plain label-edit save must not wipe it. An explicit '' clears it.
// WHITELIST: sanitizePeerCloud rebuilds only the fields named in this table, so
// a sub-key missing here is silently dropped on EVERY write. The names are the
// CLI argv-builders' own names — renaming one changes what gets dialled.
// `optional` fields are OMITTED when unset (never null): the builders test
// presence to decide whether to emit a flag. `reject` marks a field this side
// cannot dial: present ⇒ refuse the whole block rather than half-accept it.
const PEER_CLOUD_KINDS = {
  ssm:     { label: 'target',   required: ['target'],   optional: ['region', 'profile'], reject: ['ecs'] },
  kubectl: { label: 'target',   required: ['target'],   optional: ['namespace', 'context'] },
  gcloud:  { label: 'instance', required: ['instance'], optional: ['zone', 'project'] },
  az:      { label: 'target',   required: ['bastion', 'resourceGroup', 'target'] },
};

// DATA ONLY. A raw `tunnel` argv must NEVER become a peer-record field: this
// store is written from the renderer, so a persisted argv would be a
// GUI-editable command line the app later executes.
function sanitizePeerCloud(kind, raw) {
  const spec = PEER_CLOUD_KINDS[kind];
  if (!spec) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 256) : null);
  for (const f of spec.reject || []) {
    if (raw[f] != null && String(raw[f]) !== '') return null;
  }
  const out = {};
  for (const f of spec.required) {
    const v = str(raw[f]);
    if (!v) return null;
    out[f] = v;
  }
  for (const f of spec.optional || []) {
    const v = str(raw[f]);
    if (v) out[f] = v;      // absent, not null — the builders test presence
  }
  try { validateEntry({ [kind]: out }); } catch { return null; }
  return out;
}

function cloudLabel(cloud) {
  if (!cloud) return null;
  return cloud.block[PEER_CLOUD_KINDS[cloud.kind].label] || null;
}

function sanitizePeers(raw, prior) {
  if (!Array.isArray(raw)) return null;
  const priorById = new Map(
    (Array.isArray(prior) ? prior : []).map((p) => [String(p && p.id), p]),
  );
  const out = [];
  const seen = new Set();
  for (const p of raw) {
    if (!p || typeof p.id !== 'string' || seen.has(p.id)) continue;
    const url = typeof p.url === 'string' && /^https?:\/\//i.test(p.url) ? p.url : null;
    const sshHost = typeof p.sshHost === 'string' && /^[a-zA-Z0-9._@-]{1,128}$/.test(p.sshHost) ? p.sshHost : null;
    let cloud = null;
    for (const kind of Object.keys(PEER_CLOUD_KINDS)) {
      const block = sanitizePeerCloud(kind, p[kind]);
      if (!block) continue;
      if (cloud) { cloud = null; break; }   // conflicting transports → drop both
      cloud = { kind, block };
    }
    if (!url && !sshHost && !cloud) continue;
    const deployFolder = typeof p.deployFolder === 'string' && p.deployFolder.trim()
      ? p.deployFolder.trim().slice(0, 256) : null;
    const entry = {
      id: p.id,
      label: typeof p.label === 'string' && p.label ? p.label : (sshHost || url || cloudLabel(cloud)),
      url, sshHost,
      ...(cloud ? { [cloud.kind]: cloud.block } : {}),
      remotePort: Number.isInteger(p.remotePort) ? p.remotePort : 7900,
      deployFolder,
      // Pause flag: preserved STRICTLY. setDisabled's enable path deletes the
      // key, so absence = enabled — never write `disabled: false` (would defeat
      // the absence invariant syncPeerManager reads). Only a hard `=== true`
      // survives; truthy-but-not-true is dropped.
      ...(p.disabled === true ? { disabled: true } : {}),
      ...(p.relayAllowed === true ? { relayAllowed: true } : {}),
      ...(typeof p.shareAgents === 'boolean' ? { shareAgents: p.shareAgents } : {}),
      ...(p.inbox === 'claim' ? { inbox: 'claim' } : {}),
      // No `shellAllowed` here on purpose: the peer-terminal grant is a
      // SERVING-side setting (top-level `peerShellEnabled`) and never belonged
      // on an outbound record. legacyShellGrant below reads the raw input for
      // it once, on upgrade; putting it back in this whitelist would give the
      // flag two homes that disagree.
    };
    let token;
    if (typeof p.token === 'string') {
      token = p.token.trim().slice(0, 256) || null;   // '' / whitespace clears
    } else {
      const prev = priorById.get(String(p.id));
      token = (prev && typeof prev.token === 'string' && prev.token) ? prev.token : null;
    }
    if (token) entry.token = token;
    seen.add(p.id);
    out.push(entry);
  }
  return out;
}

const PEER_SECRET_KEYS = Object.freeze(['token']);

function publicPeer(peer) {
  const out = { ...peer };
  for (const key of PEER_SECRET_KEYS) delete out[key];
  if (typeof peer.url === 'string') { out.url = redactUrl(peer.url); out.urlHasCredentials = hasUrlCredentials(peer.url); }
  if ('label' in peer) out.label = shownLabel(peer.label);
  return { ...out, hasToken: !!peer.token };
}

// UPGRADE PATH for the peer-terminal grant, which used to live as
// `shellAllowed` on individual outbound peer records and is now the top-level
// `peerShellEnabled`. A version bump must never grant a capability the operator
// did not enable, nor revoke one they did — so any record that carried it means
// the box was serving and keeps serving, and no record means it does not start.
//
// MUST BE HANDED THE RAW `peers` INPUT, never the output of sanitizePeers:
// `shellAllowed` is no longer in that whitelist, so the sanitized array has
// already lost the flag. Reading it there silently revokes every upgrading
// box's grant, and the suite stays green because both halves live in this file
// and the wrong order reads as correct.
function legacyShellGrant(rawPeers) {
  return (Array.isArray(rawPeers) ? rawPeers : []).some((p) => !!(p && p.shellAllowed === true));
}

// Shared shape for the per-peer name maps (peerAttached, peerVisible,
// peerControlled): peerId -> array of session names held to the session-name
// regex. `keepEmpty` is true only for peerVisible, where an empty array means
// "show none"; for the other two an empty set is noise. A non-object returns
// null so the caller can fall back to {}.
function sanitizePeerNameMap(raw, { keepEmpty }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [id, names] of Object.entries(raw)) {
    if (!Array.isArray(names)) continue;
    const clean = names.filter((n) => typeof n === 'string' && /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/.test(n));
    if (clean.length || keepEmpty) out[id] = clean;
  }
  return out;
}

function sanitizePeerAttached(raw) {
  return sanitizePeerNameMap(raw, { keepEmpty: false });
}

function sanitizePeerVisible(raw) {
  return sanitizePeerNameMap(raw, { keepEmpty: true });
}

function sanitizePeerControlled(raw) {
  return sanitizePeerNameMap(raw, { keepEmpty: false });
}

function sanitizePeerWebOpen(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [id, rec] of Object.entries(raw)) {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(id) || !rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
    const b = rec.bounds;
    const ok = b && typeof b === 'object' && ['x', 'y', 'width', 'height'].every((k) => Number.isInteger(b[k]));
    out[id] = ok ? { bounds: { x: b.x, y: b.y, width: b.width, height: b.height } } : {};
  }
  return out;
}

// CRITICAL: this store is a WHITELIST — any key NOT reconstructed here is
// silently dropped on every write. `mounts` shipped without a line here and
// vanished on every round-trip; every persisted box-config sub-key must appear.
function sanitizeSandbox(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const port = (v, dflt) => (Number.isInteger(v) && v >= 1 && v <= 65535 ? v : dflt);
  const strOrNull = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    workDir: strOrNull(raw.workDir),
    webPort: port(raw.webPort, 7810),
    wirescopePort: port(raw.wirescopePort, 7811),
    wirePort: port(raw.wirePort, 7820),
    autoStart: raw.autoStart === true,
    image: strOrNull(raw.image),
    ref: sanitizeBoxRef(raw.ref),
    mounts: sanitizeSandboxMounts(raw.mounts),
    ports: sanitizeSandboxPorts(raw.ports),
    limits: sanitizeSandboxLimits(raw.limits),
    platform: SANDBOX_PLATFORMS.includes(raw.platform) ? raw.platform : null,
    relay: raw.relay === true,
    bootstrap: sanitizeSandboxBootstrap(raw.bootstrap),
    bootstrapHistory: sanitizeSandboxBootstrapHistory(raw.bootstrapHistory),
  };
}

function sanitizeSandboxBootstrap(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    packages: Array.isArray(r.packages) ? r.packages.filter((p) => typeof p === 'string') : [],
    setup: typeof r.setup === 'string' ? r.setup : '',
    start: typeof r.start === 'string' ? r.start : '',
  };
}

function sanitizeSandboxBootstrapHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const str = (v) => (typeof v === 'string' ? v : null);
  return raw
    .filter((row) => row && typeof row === 'object' && !Array.isArray(row))
    .map((row) => ({ at: str(row.at), writer: str(row.writer), seat: str(row.seat), field: str(row.field), sha: str(row.sha) }))
    .slice(-20);
}

function sanitizeSandboxPorts(raw) {
  if (!Array.isArray(raw)) return [];
  const isPort = (v) => Number.isInteger(v) && v >= 1 && v <= 65535;
  const out = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object' || !isPort(p.container)) continue;
    out.push({
      container: p.container,
      host: isPort(p.host) ? p.host : p.container,
      proto: SANDBOX_PORT_PROTOS.includes(p.proto) ? p.proto : 'tcp',
      allInterfaces: p.allInterfaces === true,
      label: typeof p.label === 'string' ? p.label : null,
    });
  }
  return out;
}

function sanitizeSandboxLimits(raw) {
  const ok = raw && typeof raw === 'object' && !Array.isArray(raw);
  const r = ok ? raw : {};
  return {
    cpus: typeof r.cpus === 'number' && Number.isFinite(r.cpus) ? r.cpus : null,
    memory: typeof r.memory === 'string' ? r.memory : null,
    pids: Number.isInteger(r.pids) ? r.pids : null,
    shmSize: typeof r.shmSize === 'string' ? r.shmSize : null,
  };
}

function sanitizeBoxRef(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.includes('..') || !BOX_REF_RE.test(s)) return null;
  return s;
}

function sanitizeSandboxMounts(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const m of raw) {
    if (!m || typeof m !== 'object') continue;
    const host = typeof m.host === 'string' && m.host.trim() ? m.host.trim() : null;
    if (!host) continue;
    const entry = { host, ro: m.ro === true };
    if (typeof m.container === 'string' && m.container.trim()) entry.container = m.container.trim();
    out.push(entry);
  }
  return out;
}

// Returns null ONLY for non-array input: a persisted-but-empty `boxes: []` (the
// user deleted every box) must survive, while a MISSING key falls back to the
// default seed. Collapsing both to [] would re-seed an intentionally empty list.
function sanitizeBoxes(rawBoxes) {
  if (!Array.isArray(rawBoxes)) return null;
  const out = [];
  const seen = new Set();
  for (const b of rawBoxes) {
    if (!b || typeof b !== 'object') continue;
    const id = typeof b.id === 'string' && BOX_ID_RE.test(b.id) ? b.id : null;
    if (!id || seen.has(id) || RESERVED_BOX_IDS.has(id)) continue;
    seen.add(id);
    const label = typeof b.label === 'string' && b.label.trim() ? b.label.trim().slice(0, 64) : id;
    const config = sanitizeSandbox(b.config) ?? sanitizeSandbox({});
    out.push({ id, label, config });
  }
  return out;
}

// `attempts` is the retry ceiling's ONLY durable counter, so it has to survive
// this round-trip: the notice is re-written to settings after each delivery
// attempt, and a sanitizer that dropped the field would reset the count to 0
// every time and turn a bounded retry into an unbounded one.
function sanitizeRebootNotice(v) {
  if (!v || typeof v !== 'object' || typeof v.name !== 'string' || !v.name) return null;
  const out = {
    name: v.name,
    at: Number.isFinite(v.at) ? v.at : 0,
    reason: (typeof v.reason === 'string' ? v.reason : '').slice(0, 500),
    attempts: Number.isFinite(v.attempts) && v.attempts > 0 ? Math.floor(v.attempts) : 0,
  };
  if (typeof v.launch === 'string' && v.launch) out.launch = v.launch.slice(0, 64);
  return out;
}

// Terminal reporting is a TRI-STATE because the old boolean conflated two
// independent things: whether the shell emits OSC 133 marks at all (capability
// — `[agent:term exec]` cannot answer without them) and whether the operator's
// own commands are pushed to the agent unasked (disclosure). "Let the agent run
// a command, but stop narrating everything I type" was unexpressable, and is
// almost certainly what most operators want.
const TERMINAL_REPORTS = ['off', 'asked', 'all'];
const TERMINAL_REMOTE = ['off', 'on'];
const SPILL_KEYS = ['spillTickets', 'spillMessages', 'spillProse'];

function sanitizeSpillFlags(raw) {
  const legacy = raw?.intentSpill === 'off' ? false : true;
  const out = {};
  for (const k of SPILL_KEYS) out[k] = typeof raw?.[k] === 'boolean' ? raw[k] : legacy;
  return out;
}
const TRANSCRIPT_PANE_MODES = ['conversation', 'internals'];
const SESSION_MODES = ['optimized', 'standard'];
const SETUP_CHOICES = ['optimized', 'standard', 'skipped'];

// The upgrade path, and the one place a version bump could hand an agent a
// capability nobody enabled. Both directions are deliberate:
//   true  -> 'all'  — they had the firehose and keep it.
//   false -> 'off'  — NOT 'asked'. They declined the capability too, as far as
//     anyone can tell from a boolean, and granting a privileged one during an
//     upgrade they did not ask for is the wrong default even when it is
//     probably what they want. One control, one click, once.
// A settings file carrying NEITHER key predates the feature entirely and lands
// on 'off' for the same reason — `_load`'s per-key fallback to the DEFAULT
// would otherwise let the new 'asked' default in through the other door.
function sanitizeTerminalReports(raw) {
  if (TERMINAL_REPORTS.includes(raw?.terminalReports)) return raw.terminalReports;
  if (typeof raw?.terminalReporting === 'boolean') return raw.terminalReporting ? 'all' : 'off';
  return 'off';
}

// The speech rate, resolved rather than rejected. `say -r` accepts any integer
// and speaks at it — 5 wpm narrates one sentence for minutes and looks exactly
// like a wedged box — so an out-of-range or non-integer value falls back to the
// chosen default instead of reaching the argv. Bounds match speaker.js's
// MIN_RATE/MAX_RATE; they are duplicated rather than imported because stores.js
// is loaded before whenReady and must stay free of the process side.
function sanitizeSpeakRate(raw) {
  return Number.isInteger(raw) && raw >= 80 && raw <= 400 ? raw : DEFAULT_UI_SETTINGS.speakRate;
}

function deepFreeze(v) {
  if (!v || typeof v !== 'object' || Object.isFrozen(v)) return v;
  for (const k of Object.keys(v)) deepFreeze(v[k]);
  return Object.freeze(v);
}

function initStores(userDataPath, {
  log, registryDir, resourcesDir, skillsResourcesDir, envDefaultsFile, knownSkillNames, seedWritable,
} = {}) {
  // Path locals — derived here so nothing needs app.getPath before whenReady.
  const PERSIST_FILE = path.join(userDataPath, 'sessions.json');
  const PERSIST_BACKUP = `${PERSIST_FILE}.bak`;
  const LIVING_MIGRATED_FILE = path.join(userDataPath, 'intents-living-migrated');
  const TEMPLATES_FILE = path.join(userDataPath, 'templates.json'); // legacy — migration only
  const TEMPLATES_DIR = path.join(registryDir, 'library', 'templates');
  const WORKSPACES_FILE = path.join(userDataPath, 'workspaces.json');
  const PROMPTS_FILE = path.join(userDataPath, 'prompts.json'); // legacy — migration only
  const AGENT_DEFAULTS_FILE = path.join(userDataPath, 'agent-defaults.json');
  const UI_SETTINGS_FILE = path.join(userDataPath, 'ui-settings.json');
  const REMINDERS_FILE = path.join(userDataPath, 'reminders.json');
  const NOTIFICATIONS_FILE = path.join(userDataPath, 'notifications.json');
  const MISFIRES_FILE = path.join(userDataPath, 'intent-misfires.jsonl');
  const ENV_SCOPES_FILE = path.join(userDataPath, 'env-scopes.json');
  const SKILLS_SEEN_FILE = path.join(userDataPath, 'skills-seen.json');
  const SETUP_FILE = path.join(registryDir, 'setup.json');
  const PROMPTS_DIR = path.join(registryDir, 'library', 'prompts');
  const AGENTS_DIR = path.join(registryDir, 'agents');
  const SKILLS_LIB_DIR = path.join(registryDir, 'skills');
  const EXEC_DIR = path.join(registryDir, 'library', 'exec');
  const MCP_DIR = path.join(registryDir, 'library', 'mcp');

  let launchBakTaken = false;
  let orphanWorkspacesSynthesized = false;

  let persistRefusedLogged = false;
  let persistUncheckedLogged = false;
  const storeSay = (level) => (line) => {
    const text = line.replace(/(moved aside to ).*[\\/]/, '$1');
    if (log && log[level]) log[level]('stores', text);
    else console[level](text);
  };
  const storeLog = { warn: storeSay('warn'), error: storeSay('error') };
  const { readStoreJson, quarantine, refuseUnreadable, quarantinedFiles } = createStoreJson({ log: storeLog });
  const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

  let livingMigrated = false;
  function markLivingMigrated() {
    if (livingMigrated) return;
    try { atomicWriteFileSync(LIVING_MIGRATED_FILE, ''); livingMigrated = true; } catch {}
  }

  let recordCache = null;
  function persistStamp() {
    try {
      const st = fs.statSync(PERSIST_FILE, { bigint: true });
      return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
    } catch { return null; }
  }

  const RECOVERY_LINES = {
    restored: 'sessions.json was moved aside; recovered from .bak (launch snapshot)',
    incomplete: 'sessions.json was moved aside; .bak was read but the restored list could not be saved',
    lost: 'sessions.json was moved aside; no usable .bak, no session was restored',
    blocked: 'sessions.json was moved aside; .bak could not be read, saves are refused until it can be',
  };
  const recoveryEvents = [];
  let recoveryListener = null;
  let recoveryFlushPending = false;
  const raisedThisRun = new Set();
  let unrecoveredCopy = null;
  let backupStamp = null;

  const isSessionList = (v) => Array.isArray(v) && (!v.length || v.some(isPlainObject));

  function persistBackupAt() {
    try { return fs.statSync(PERSIST_BACKUP).mtime.getTime(); } catch (e) {
      if (e && e.code === 'ENOENT') return null;
      throw e;
    }
  }

  function persistBackupAtIfKnown() {
    try { return persistBackupAt(); } catch { return null; }
  }

  function backupWrittenAt(backupAt) {
    return backupStamp && backupStamp.stampedAt === backupAt ? backupStamp.writtenAt : backupAt;
  }

  function stampBackupRecovered(writtenAt) {
    try {
      const now = new Date();
      fs.utimesSync(PERSIST_BACKUP, now, now);
      backupStamp = { stampedAt: persistBackupAt(), writtenAt };
    } catch {}
  }

  function copyMovedAsideAfter(backupAt) {
    let newest = null;
    let newestAt = backupAt;
    for (const name of fs.readdirSync(userDataPath)) {
      const at = movedAsideAt(PERSIST_FILE, name);
      if (at > newestAt) { newest = name; newestAt = at; }
    }
    return newest || unrecoveredCopy;
  }

  function endRecoveryRun() {
    raisedThisRun.clear();
    unrecoveredCopy = null;
  }

  function flushRecovery() {
    recoveryFlushPending = false;
    for (const event of recoveryEvents.splice(0)) {
      try { recoveryListener(event); } catch { storeLog.warn('the note about the damaged sessions.json could not be delivered'); }
    }
  }

  function scheduleRecoveryFlush() {
    if (!recoveryListener || recoveryFlushPending || !recoveryEvents.length) return;
    recoveryFlushPending = true;
    setImmediate(flushRecovery);
  }

  function raiseRecovery(kind, kept, backupAt) {
    if (kind === 'incomplete' || kind === 'blocked') {
      unrecoveredCopy = kept;
      if (raisedThisRun.has(kind)) return;
      raisedThisRun.add(kind);
    } else endRecoveryRun();
    storeLog.error(RECOVERY_LINES[kind]);
    recoveryEvents.push({ kind, kept, backupAt });
    scheduleRecoveryFlush();
  }

  const persistence = {
    setRecoveryListener(fn) {
      recoveryListener = fn;
      scheduleRecoveryFlush();
    },
    _records() {
      const stamp = persistStamp();
      if (stamp !== null && recordCache && recordCache.stamp === stamp) return recordCache.byName;
      recordCache = null;
      const byName = new Map();
      for (const e of this._load()) if (!byName.has(e.name)) byName.set(e.name, e);
      if (stamp !== null && !this._unreadable) recordCache = { stamp, byName };
      return byName;
    },
    records() {
      const byName = this._records();
      return (name) => deepFreeze(byName.get(name)) || null;
    },
    _load() {
      const primary = readStoreJson(PERSIST_FILE);
      if (primary.state === 'ok' && !isSessionList(primary.value)) {
        primary.state = quarantine(PERSIST_FILE, Array.isArray(primary.value) ? 'holds no session record' : 'is not an array');
      }
      this._unreadable = primary.state === 'unreadable';
      if (primary.state === 'ok') {
        if (unrecoveredCopy) stampBackupRecovered(backupWrittenAt(persistBackupAtIfKnown()));
        endRecoveryRun();
      }
      const moved = primary.state === 'quarantined';
      let backupAt = moved ? persistBackupAtIfKnown() : null;
      let kept = moved ? path.basename(quarantinedFiles.get(PERSIST_FILE)) : null;
      if (primary.state === 'absent') {
        try {
          backupAt = persistBackupAt();
          if (backupAt !== null) kept = copyMovedAsideAfter(backupAt);
        } catch (e) {
          this._unreadable = true;
          if (!persistUncheckedLogged) {
            persistUncheckedLogged = true;
            storeLog.error(`sessions.json is missing and its folder or .bak could not be checked (${(e && e.code) || 'no error code'})`);
          }
          return [];
        }
      }
      const bak = kept ? readStoreJson(PERSIST_BACKUP, isSessionList) : null;
      if (bak && bak.state === 'unreadable') this._unreadable = true;
      if (!this._unreadable) persistRefusedLogged = persistUncheckedLogged = false;
      const writtenAt = backupWrittenAt(backupAt);
      if (bak && bak.state !== 'ok') {
        if (!this._unreadable) markLivingMigrated();
        raiseRecovery(this._unreadable ? 'blocked' : 'lost', kept, writtenAt);
        return [];
      }
      if (!bak && primary.state !== 'ok') { if (!this._unreadable) markLivingMigrated(); return []; }
      const all = (bak || primary).value.filter(isPlainObject);
      let changed = !!bak;
      const touched = [];
      let rewrote = false;
      if (!livingMigrated && fs.existsSync(LIVING_MIGRATED_FILE)) livingMigrated = true;
      const migrate = !this._unreadable && !livingMigrated;
      for (const e of all) {
        if (!e.workspaceId) { e.workspaceId = DEFAULT_WORKSPACE_ID; changed = true; }
        const m = migrate ? migrateLivingAllowlist(e.intents) : e.intents;
        if (m !== e.intents) { e.intents = m; changed = rewrote = true; if (e.name) touched.push(e); }
      }
      const saved = changed && !this._unreadable && this._save(all, null, raisedThisRun.has('incomplete'));
      if (bak && saved) stampBackupRecovered(writtenAt);
      if (bak) raiseRecovery(saved ? 'restored' : 'incomplete', kept, writtenAt);
      if (saved) for (const e of touched) this._writeSeatJson(e.name, e);
      if (migrate && (saved || !rewrote)) markLivingMigrated();
      return all;
    },
    _save(entries, touched = null, quiet = false) {
      recordCache = null;
      if (this._unreadable) {
        if (!persistRefusedLogged) {
          persistRefusedLogged = true;
          storeLog.error('the session list could not be read or restored; changes are not saved until it can be');
        }
        return false;
      }
      let ok = true;
      try {
        if (!launchBakTaken) {
          launchBakTaken = true;
          try {
            const cur = fs.readFileSync(PERSIST_FILE, 'utf-8');
            if (Array.isArray(JSON.parse(cur))) atomicWriteFileSync(PERSIST_BACKUP, cur);
          } catch {}
        }
        atomicWriteFileSync(PERSIST_FILE, JSON.stringify(entries, null, 2));
      } catch (e) {
        ok = false;
        if (!quiet) storeLog.error(`persistence save failed: ${e.code || e.message}`);
      }
      if (ok && touched) this._writeSeatJson(touched, entries.find((s) => s && s.name === touched) || null);
      return ok;
    },
    list() {
      return this._load();
    },
    listForWorkspace(workspaceId) {
      return this._load().filter(s => s.workspaceId === workspaceId);
    },
    _writeSeatJson(name, entry) {
      if (!entry || !registryDir || !seatLayoutActive(registryDir, fs)) return false;
      const dir = seatDirFor(registryDir, name);
      if (!fs.existsSync(dir)) return false;
      const { env, ...rest } = entry;
      try {
        atomicWriteFileSync(path.join(dir, 'seat.json'), `${JSON.stringify(rest, null, 2)}\n`);
        return true;
      } catch (e) {
        if (log && log.warn) log.warn('stores', `seat.json not written for ${name} (${e.message})`);
        return false;
      }
    },
    snapshotSeat(name) {
      return this._writeSeatJson(name, this.get(name));
    },
    upsert(entry) {
      const all = this._load();
      const idx = all.findIndex(s => s.name === entry.name);
      if (idx >= 0) {
        const { teamExecGrants: _staleGrants, ...prior } = all[idx];
        const sameGen = entry.createdAt === undefined || entry.createdAt === all[idx].createdAt;
        all[idx] = { ...(sameGen ? all[idx] : prior), ...entry };
      } else all.push(entry);
      this._save(all, entry.name);
    },
    remove(name) {
      this._save(this._load().filter(s => s.name !== name));
    },
    setSessionId(name, sessionId) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry && entry.sessionId !== sessionId) {
        entry.sessionId = sessionId;
        const hist = (Array.isArray(entry.sessionIds) ? entry.sessionIds : []).filter((id) => id !== sessionId);
        hist.push(sessionId);
        if (entry.class === 'assistant' && hist.length > SESSION_IDS_CAP) {
          const evicted = hist.splice(0, hist.length - SESSION_IDS_CAP);
          const retired = Array.isArray(entry.retiredSessionIds) ? entry.retiredSessionIds : [];
          for (const id of evicted) if (!retired.includes(id)) retired.push(id);
          entry.retiredSessionIds = retired;
        }
        entry.sessionIds = hist;
        this._save(all, name);
      }
    },
    clearSessionId(name) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry || entry.sessionId === null) return;
      entry.sessionId = null;
      this._save(all, name);
    },
    setHoldUntil(name, holdUntil) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return;
      if (holdUntil && holdUntil > 0) entry.holdUntil = holdUntil;
      else delete entry.holdUntil;
      this._save(all, name);
    },
    // Perpetual keep-warm is a SEAT property, not a duration: it is stored as its
    // own boolean rather than a very large holdUntil, because rearmPlan and the
    // renderer both treat holdUntil as a real timestamp and would render a
    // sentinel as a date far in the future.
    setKeepWarmAlways(name, on) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return;
      if (on) entry.keepWarmAlways = true;
      else delete entry.keepWarmAlways;
      this._save(all, name);
    },
    setKeepRunning(name, on) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return;
      if (on) entry.keepRunning = true;
      else delete entry.keepRunning;
      this._save(all, name);
    },
    setLabel(name, label) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        entry.label = label;
        this._save(all, name);
      }
    },
    rename(name, newName) {
      const all = this._load();
      if (all.some(s => s.name === newName)) return false;
      const entry = all.find(s => s.name === name);
      if (!entry) return false;
      entry.name = newName;
      delete entry.label;
      this._save(all, newName);
      return true;
    },
    setWorktree(name, worktree) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return;
      if (worktree && worktree.path) entry.worktree = worktree;
      else delete entry.worktree;
      this._save(all, name);
    },
    setArchived(name, archived, cause = null) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return;
      if (archived) entry.archivedAt = Date.now();
      else delete entry.archivedAt;
      if (archived && cause) entry.archiveCause = cause;
      else delete entry.archiveCause;
      this._save(all, name);
    },
    setExited(name, exit) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return;
      if (!exit && !('exitedAt' in entry) && !('exitCode' in entry) && !('exitSignal' in entry)) return;
      delete entry.exitedAt;
      delete entry.exitCode;
      delete entry.exitSignal;
      if (exit) {
        entry.exitedAt = Date.now();
        entry.exitCode = typeof exit.exitCode === 'number' ? exit.exitCode : null;
        if (exit.signal) entry.exitSignal = exit.signal;
      }
      this._save(all, name);
    },
    setExtraArgs(name, extraArgs) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        entry.extraArgs = extraArgs;
        this._save(all, name);
      }
    },
    setIo(name, io) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        entry.io = io === 'stream' ? 'stream' : 'pty';
        this._save(all, name);
      }
    },
    setNoWire(name, on) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return;
      if (on === true) entry.noWire = true;
      else delete entry.noWire;
      this._save(all, name);
    },
    setEffort(name, effort) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        entry.effort = (typeof effort === 'string' && effort) ? effort : null;
        this._save(all, name);
      }
    },
    setVoice(name, mode) {
      if (!VOICE_MODES.includes(mode)) return false;
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return false;
      entry.voice = mode;
      this._save(all, name);
      return true;
    },
    setRosterSent(name) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return;
      entry.rosterSentAt = Date.now();
      this._save(all, name);
    },
    setProxy(name, proxy) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        entry.proxy = proxy;
        this._save(all, name);
      }
    },
    setSystemPrompt(name, body) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        entry.systemPrompt = body || null;
        this._save(all, name);
      }
    },
    setPromptRefs(name, systemPromptFile, appendPromptFiles) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        entry.systemPromptFile = systemPromptFile || null;
        entry.appendPromptFiles = Array.isArray(appendPromptFiles) ? appendPromptFiles : [];
        this._save(all, name);
      }
    },
    setAgents(name, agents, denyBuiltins) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        entry.agents = Array.isArray(agents) ? agents : [];
        entry.denyBuiltins = Array.isArray(denyBuiltins) ? denyBuiltins : [];
        this._save(all, name);
      }
    },
    setDisabledTools(name, disabledTools) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        entry.disabledTools = Array.isArray(disabledTools) ? disabledTools : [];
        this._save(all, name);
      }
    },
    setDisabledSkills(name, disabledSkills) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        entry.disabledSkills = Array.isArray(disabledSkills) ? disabledSkills : [];
        this._save(all, name);
      }
    },
    setInjectSkills(name, injectSkills) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        entry.injectSkills = Array.isArray(injectSkills) ? injectSkills : [];
        this._save(all, name);
      }
    },
    // Per-session intent-gate allowlist (send-side; see intent-catalog). Like
    // setStripLevel this stores the DIVERGENCE only: an ARRAY (incl. [] =
    // everything gated) persists; NULL removes the key so the seat reverts to the
    // living all-enabled default — never a frozen array. The fire-time gate reads
    // this fresh, so writing it applies immediately (no respawn needed).
    setIntents(name, intents) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        if (Array.isArray(intents)) entry.intents = intents.map(String);
        else delete entry.intents;
        this._save(all, name);
      }
    },
    // Per-session plugin capability grants (t190) — `<pluginId>:<capability>`
    // tokens. Same file and the same divergence-only rule as setIntents, but the
    // polarity is inverted and that is deliberate: an ABSENT key means NO plugin
    // reaches this session, never the living all-enabled default. A scoped
    // plugin that defaulted to granted would reach every seat created before it
    // was installed.
    //
    // No agent-facing writer, by omission: a seat granting a plugin the right to
    // read its own thinking is not a decision the seat gets to make.
    setGrantable(name, grantable) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return;
      const src = grantable && typeof grantable === 'object' && !Array.isArray(grantable) ? grantable : null;
      const list = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x))] : []);
      const prev = src && entry.grantable && typeof entry.grantable === 'object' ? entry.grantable : {};
      const pick = (k) => list(src && k in src ? src[k] : prev[k]);
      const next = { execCommands: pick('execCommands'), intents: pick('intents'), flags: pick('flags') };
      if (next.execCommands.length || next.intents.length || next.flags.length) entry.grantable = next;
      else delete entry.grantable;
      this._save(all, name);
    },
    setPluginGrants(name, grants) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        if (Array.isArray(grants) && grants.length) entry.pluginGrants = grants.map(String);
        else delete entry.pluginGrants;
        this._save(all, name);
      }
    },
    // Unlike setPluginGrants above, an EMPTY array is a real value and persists: absent
    // means core-shipped plugins, so storing "no plugins" as absence widens the seat.
    setPlugins(name, plugins) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        if (Array.isArray(plugins)) entry.plugins = plugins.map(String);
        else delete entry.plugins;
        this._save(all, name);
      }
    },
    setCwd(name, cwd) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry && typeof cwd === 'string' && cwd) {
        entry.cwd = cwd;
        this._save(all, name);
      }
    },
    setExecCommands(name, execCommands) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        if (Array.isArray(execCommands) && execCommands.length) entry.execCommands = execCommands.map(String);
        else delete entry.execCommands;
        this._save(all, name);
      }
    },
    setTeamExecGrants(name, grants) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return false;
      if (Array.isArray(grants) && grants.length) entry.teamExecGrants = grants.map((g) => ({ id: String(g.id), team: String(g.team), by: String(g.by), at: Number(g.at) || 0, gen: typeof g.gen === 'number' ? g.gen : null }));
      else delete entry.teamExecGrants;
      this._save(all, name);
      return true;
    },
    setMcpServers(name, mcpServers) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        if (Array.isArray(mcpServers) && mcpServers.length) entry.mcpServers = mcpServers.map(String);
        else delete entry.mcpServers;
        this._save(all, name);
      }
    },
    setEnv(name, env) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        if (env && typeof env === 'object' && Object.keys(env).length) entry.env = { ...env };
        else delete entry.env;
        this._save(all, name);
      }
    },
    // Per-session wirescope strip-aggressiveness LEVEL (a cumulative ladder, not
    // independent toggles): 0 = off, 1 = strip prior thinking, 2 = + strip
    // superseded tool results. Each level is a superset of the one below. clodex
    // is authoritative — the proxy's overrides are in-memory, so the poller
    // re-asserts the level's wire state on relink (see ProxyPoller._tick).
    setStripLevel(name, level) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        const lvl = (level === 1 || level === 2) ? level : 0;
        if (lvl > 0) entry.stripLevel = lvl; else delete entry.stripLevel;
        delete entry.stripThinking; // migrate off the old boolean field
        this._save(all, name);
      }
    },
    // Auto-compact-before-cold is default ON, so only the opt-OUT is stored
    // (autoCompact:false); enabling deletes the field. Legacy entries without
    // the field are therefore on — see autoCompactOf.
    setAutoCompact(name, on) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (entry) {
        if (on === false) entry.autoCompact = false; else delete entry.autoCompact;
        this._save(all, name);
      }
    },
    setIdleClear(name, idleClear) {
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return false;
      const afterMs = idleClearAfterMs(idleClear);
      if (afterMs) entry.idleClear = { afterMs }; else delete entry.idleClear;
      this._save(all, name);
      return true;
    },
    markDigested(name, sessionId) {
      if (!sessionId) return;
      const all = this._load();
      const entry = all.find(s => s.name === name);
      if (!entry) return;
      const d = (Array.isArray(entry.digested) ? entry.digested : []).filter((id) => id !== sessionId);
      d.push(sessionId);
      entry.digested = d.slice(-50);
      this._save(all, name);
    },
    get(name) {
      const entry = this._records().get(name);
      return entry ? structuredClone(entry) : null;
    },
  };

  // The keys the New/Edit dialog FULLY controls — a maintained pair with
  // collectFormConfig()'s return object in renderer.js. save()'s merge-preserve
  // treats these as editor-owned, so an OMITTED owned key on an edit save means
  // "the user cleared it", not "preserve the stored value"; only NON-owned keys
  // are carried forward. A new conditionally-omitted key in collectFormConfig
  // MUST be added here too, or merge-preserve resurrects it after a clear.
  const EDITOR_OWNED = new Set([
    'type', 'cwd', 'extraArgs', 'proxy', 'agents', 'execCommands', 'intents',
    'autoCompact', 'noWire', 'denyBuiltins', 'disabledTools', 'disabledSkills',
    'injectSkills', 'stripLevel', 'systemPromptFile', 'appendPromptFiles',
    'plugins', 'tools', 'io', 'effort', 'mcpServers',
  ]);
  const templates = {
    // Confines the SUFFIXED basename, not the bare name: `${name}.json` is what
    // actually becomes a path, and a bare-name check would pass `../evil` only
    // to have the suffix land it outside anyway.
    _file(name) { return confineOrThrow(TEMPLATES_DIR, `${name}.json`, 'template name'); },
    _sameFile(a, b) {
      try {
        const sa = fs.statSync(this._file(a));
        const sb = fs.statSync(this._file(b));
        return sa.ino === sb.ino && sa.dev === sb.dev;
      } catch { return false; }
    },
    _read(name) {
      try { const o = JSON.parse(fs.readFileSync(this._file(name), 'utf-8')); return (o && typeof o === 'object') ? o : null; }
      catch { return null; }
    },
    _prior(name) {
      let file;
      try { file = this._file(name); } catch { return null; }
      let prior = null;
      try { prior = JSON.parse(fs.readFileSync(file, 'utf-8')); }
      catch (err) { if (err && err.code === 'ENOENT') return null; }
      if (prior && typeof prior === 'object' && !Array.isArray(prior)) return prior;
      throw new Error(`template not saved: ${name}.json cannot be read as a template — repair or remove it first`);
    },
    list() {
      let files;
      try { files = fs.readdirSync(TEMPLATES_DIR); }
      catch { return []; } // dir absent (nothing saved yet) → empty
      const out = [];
      for (const f of files) {
        if (!f.endsWith('.json')) continue;
        try {
          const obj = JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, f), 'utf-8'));
          if (!obj || typeof obj !== 'object') continue;
          const stem = f.slice(0, -'.json'.length);
          out.push({ ...obj, name: stem, id: stem });
        } catch { /* skip a malformed file, like agentLibrary */ }
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    dirWritable() {
      try { fs.accessSync(TEMPLATES_DIR, fs.constants.W_OK); return true; }
      catch (e) { return !!e && e.code === 'ENOENT'; }
    },
    _write(name, template) {
      ensureDir(TEMPLATES_DIR);
      const { id, ...body } = template;
      body.name = name; // portability hint; read treats the filename as canonical
      atomicWriteFileSync(this._file(name), JSON.stringify(body, null, 2));
    },
    _overPrior(prior, template) {
      const merged = {};
      if (prior) for (const [k, v] of Object.entries(prior)) {
        if (!EDITOR_OWNED.has(k)) merged[k] = v;
      }
      return Object.assign(merged, template);
    },
    // Rename-in-place: the caller passes the OLD name as `id` and the NEW one as
    // `name`. Dest-collision is the caller's check; this trusts it.
    save(template) {
      if (typeof template?.name !== 'string' || !template.name) throw new Error('template name required');
      const priorId = (typeof template.id === 'string' && template.id) ? template.id : null;
      const prior = priorId ? this._prior(priorId) : null;
      if (priorId !== template.name) this._prior(template.name);
      this._write(template.name, this._overPrior(prior, template));
      if (priorId && priorId !== template.name && this._sameFile(priorId, template.name)) {
        fs.renameSync(this._file(priorId), this._file(template.name));
      } else if (priorId && priorId !== template.name) {
        // Rename cleanup. A refused `id` is swallowed here and that is not the
        // false-green the other verbs had: _write() confines on the way IN, so
        // a name-illegal id can never name a file this store wrote, and there
        // is nothing for a caller to learn from the refusal.
        try { fs.unlinkSync(this._file(priorId)); } catch {}
      }
    },
    // Case-insensitive scan that overwrites the matching EXACT filename, keeping
    // its original casing — otherwise a case-sensitive FS ends up holding both
    // Foo.json and foo.json.
    saveByName(template, { keepUnowned = false, keepTools = false, seed = null } = {}) {
      const wanted = (template.name || '').toLowerCase();
      let target = template.name;
      try {
        for (const f of fs.readdirSync(TEMPLATES_DIR)) {
          if (f.endsWith('.json') && f.slice(0, -'.json'.length).toLowerCase() === wanted) {
            target = f.slice(0, -'.json'.length); // keep original casing
            break;
          }
        }
      } catch { /* dir absent → first save under template.name */ }
      const existing = this._prior(target);
      const prior = keepUnowned ? (existing || (seed ? seed() : null)) : null;
      const body = keepUnowned ? this._overPrior(prior, template) : template;
      if (keepTools && prior && prior.tools !== undefined && !('tools' in template)) body.tools = prior.tools;
      this._write(target, body);
      return { ...body, name: target, id: target };
    },
    remove(id) {
      const file = this._file(id); // refused id throws; ENOENT does not
      try { fs.unlinkSync(file); } catch {}
    },
  };

  const workspaces = {
    _load() {
      const r = readStoreJson(WORKSPACES_FILE, Array.isArray);
      this._unreadable = r.state === 'unreadable';
      if (this._unreadable) return [{ id: DEFAULT_WORKSPACE_ID, name: 'Workspace', bounds: null }];
      return r.state === 'ok' && Array.isArray(r.value) ? r.value.filter(isPlainObject) : [];
    },
    _save(entries) {
      if (this._unreadable) refuseUnreadable(WORKSPACES_FILE);
      try {
        atomicWriteFileSync(WORKSPACES_FILE, JSON.stringify(entries, null, 2));
      } catch (e) { console.error('workspaces save failed:', e); }
    },
    recorded() {
      const all = this._load();
      if (this._unreadable) throw new Error(`${path.basename(WORKSPACES_FILE)} could not be read`);
      return all;
    },
    list() {
      let all = this._load();
      let dirty = false;
      if (all.length === 0) {
        all = [{ id: DEFAULT_WORKSPACE_ID, name: 'Workspace', bounds: null }];
        dirty = true;
      }
      if (!orphanWorkspacesSynthesized && !this._unreadable) {
        orphanWorkspacesSynthesized = true;
        const seats = persistence.list();
        if (!persistence._unreadable) {
          const have = new Set(all.map((w) => w.id));
          const ids = [...new Set(seats.map((e) => e && e.workspaceId).filter((id) => id && !have.has(id)))];
          if (ids.length) {
            for (const id of ids) all.push({ id, name: id, bounds: null });
            dirty = true;
            console.warn(`workspaces.json: synthesized ${ids.length} workspace record(s) for seats whose workspace was missing: ${ids.join(', ')}`);
          }
        }
      }
      if (dirty) this._save(all);
      return all;
    },
    get(id) { return this._load().find(w => w.id === id) || null; },
    upsert(ws) {
      const all = this._load();
      const idx = all.findIndex(w => w.id === ws.id);
      if (idx >= 0) all[idx] = { ...all[idx], ...ws };
      else all.push(ws);
      this._save(all);
    },
    remove(id) {
      const all = this._load().filter(w => w.id !== id);
      this._save(all);
    },
    setName(id, name) {
      if (/[\x00-\x1f\x7f\u2028\u2029]/.test(String(name))) throw new Error('workspace name may not contain control characters');
      const all = this._load();
      const w = all.find(x => x.id === id);
      if (w) { w.name = name; this._save(all); }
    },
    setBounds(id, bounds) {
      const all = this._load();
      const w = all.find(x => x.id === id);
      if (w) { w.bounds = bounds; this._save(all); }
    },
    setView(id, view) {
      const all = this._load();
      const w = all.find(x => x.id === id);
      if (!w) return;
      w.view = { ...(w.view || {}), ...(view || {}) };
      this._save(all);
    },
    setZoomFactor(id, factor) {
      const all = this._load();
      const w = all.find(x => x.id === id);
      if (w) {
        if (typeof factor === 'number' && factor !== 1) w.zoomFactor = factor;
        else delete w.zoomFactor;
        this._save(all);
      }
    },
    touch(id) {
      const all = this._load();
      const w = all.find(x => x.id === id);
      if (w) { w.lastFocusedAt = Date.now(); this._save(all); }
    },
    setOpen(id, open) {
      const all = this._load();
      const w = all.find(x => x.id === id);
      if (w) {
        if (open) w.open = true; else delete w.open;
        this._save(all);
      }
    },
    sortedByRecent() {
      return this.list().slice().sort((a, b) =>
        (b.lastFocusedAt || 0) - (a.lastFocusedAt || 0),
      );
    },
  };

  // Prompts library — ~/.clodex/library/prompts/{system,append}/*.md.
  // kind = subfolder, NOT frontmatter: a `system` file is handed to the CLI
  // verbatim via --system-prompt-file, so there must be nothing to strip.
  // Identity is the filename stem, and appends apply in filename sort order.
  const promptLibrary = {
    // BOTH segments are caller-supplied. `kind` is allow-listed on save()
    // (PROMPT_KINDS, a closed set — correct, and stronger than a regex), but
    // list/raw/remove take it unchecked, so the containment has to be here.
    _dir(kind) { return confineOrThrow(PROMPTS_DIR, kind, 'prompt kind'); },
    _file(kind, stem) { return confineOrThrow(this._dir(kind), `${stem}.md`, 'prompt name'); },
    list(kind) {
      const kinds = kind ? [kind] : PROMPT_KINDS;
      const out = [];
      for (const k of kinds) {
        let files;
        try { files = fs.readdirSync(this._dir(k)); }
        catch { continue; }
        for (const f of files) {
          if (!f.endsWith('.md')) continue;
          const stem = f.replace(/\.md$/, '');
          let body = '';
          try { body = fs.readFileSync(path.join(this._dir(k), f), 'utf-8'); }
          catch { continue; }
          out.push({ name: stem, kind: k, body, file: f });
        }
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    raw(kind, stem) {
      try { return fs.readFileSync(this._file(kind, stem), 'utf-8'); }
      catch { return null; }
    },
    save(kind, stem, content) {
      if (!PROMPT_KINDS.includes(kind)) throw new Error(`invalid prompt kind: ${kind}`);
      if (!PROMPT_NAME_RE.test(stem)) throw new Error(`invalid prompt name: ${stem}`);
      ensureDir(this._dir(kind));
      atomicWriteFileSync(this._file(kind, stem), String(content ?? ''));
      return this.list();
    },
    remove(kind, stem) {
      const file = this._file(kind, stem); // refused kind/name throws; ENOENT does not
      try { fs.unlinkSync(file); } catch {}
      return this.list();
    },
  };

  function slugifyPromptName(s) {
    const slug = String(s || '').trim().toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    return slug || `prompt-${Date.now()}`;
  }

  function migratePromptsJson() {
    let entries;
    try { entries = JSON.parse(fs.readFileSync(PROMPTS_FILE, 'utf-8')); }
    catch { return; }
    if (!Array.isArray(entries) || !entries.length) return;
    ensureDir(promptLibrary._dir('append'));
    for (const p of entries) {
      const stem = slugifyPromptName(p.title || p.id);
      const dest = promptLibrary._file('append', stem);
      if (fs.existsSync(dest)) continue;
      try { fs.writeFileSync(dest, String(p.body ?? ''), { mode: 0o600 }); } catch {}
    }
    try { fs.renameSync(PROMPTS_FILE, `${PROMPTS_FILE}.migrated`); } catch {}
  }

  function migrateTemplatesJson() {
    let entries;
    try { entries = JSON.parse(fs.readFileSync(TEMPLATES_FILE, 'utf-8')); }
    catch { return; }
    if (!Array.isArray(entries) || !entries.length) return;
    ensureDir(TEMPLATES_DIR);
    for (const t of entries) {
      if (!t || typeof t !== 'object') continue;
      // slugifyPromptName's charset, but WITHOUT its prompt-<ts> fallback: an
      // empty slug drops the entry (no template-<ts> junk in the library).
      const stem = String(t.name || '').trim().toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
      if (!stem) continue; // empty slug → drop (recoverable from .migrated)
      const dest = templates._file(stem);
      if (fs.existsSync(dest)) continue; // first-wins on a slug collision
      const { id, ...body } = t; // strip the vestigial synthetic id
      body.name = stem;
      try { fs.writeFileSync(dest, JSON.stringify(body, null, 2), { mode: 0o600 }); } catch {}
    }
    try { fs.renameSync(TEMPLATES_FILE, `${TEMPLATES_FILE}.migrated`); } catch {}
  }

  const agentDefaults = {
    _load() {
      const r = readStoreJson(AGENT_DEFAULTS_FILE, isPlainObject);
      this._unreadable = r.state === 'unreadable';
      const obj = r.value;
      return (r.state === 'ok' && obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
    },
    _save(map) {
      if (this._unreadable) refuseUnreadable(AGENT_DEFAULTS_FILE);
      try {
        atomicWriteFileSync(AGENT_DEFAULTS_FILE, JSON.stringify(map, null, 2));
      } catch (e) { console.error('agent-defaults save failed:', e); }
    },
    getStrip(name) {
      const map = this._load();
      const e = Object.hasOwn(map, name) ? map[name] : null;
      return (e && (e.strip === 1 || e.strip === 2)) ? e.strip : 0;
    },
    setStrip(name, level) {
      const map = this._load();
      const lvl = (level === 1 || level === 2) ? level : 0;
      const e = (Object.hasOwn(map, name) && map[name]) || {};
      if (lvl > 0) e.strip = lvl; else delete e.strip;
      if (Object.keys(e).length) map[name] = e; else delete map[name];
      this._save(map);
    },
    // Tri-state, each set below: key ABSENT -> the in-code floor; key PRESENT
    // (even EMPTY) -> the stored list, so [] means "deny nothing" — but a non-empty
    // skill list is upgraded on read (docs/notes/stores.md). Keyed "*", not a legal
    // session name, so it cannot collide with a per-agent entry.
    getDefaultDeny() {
      const e = this._load()['*'];
      if (e && Array.isArray(e.deny)) return e.deny.filter((t) => CLAUDE_TOOLS.includes(t));
      return DEFAULT_TOOL_DENY_FLOOR.slice();
    },
    setDefaultDeny(list) {
      const map = this._load();
      const clean = Array.isArray(list)
        ? [...new Set(list.filter((t) => CLAUDE_TOOLS.includes(t)))]
        : [];
      const e = map['*'] || {};
      e.deny = clean;
      map['*'] = e;
      this._save(map);
    },
    getDefaultSkillDeny() {
      const e = this._load()['*'];
      if (!e || !Array.isArray(e.denySkills)) return DEFAULT_SKILL_DENY_FLOOR.slice();
      const stored = [...new Set(e.denySkills.filter((s) => typeof s === 'string' && s))];
      if (!stored.length || stored.some(isSkillDenyDirective)) return stored;
      if (typeof knownSkillNames !== 'function') return stored;
      let known;
      try { known = knownSkillNames(); } catch { return stored; }
      if (!Array.isArray(known) || !known.length) return stored;
      if (!skillsSeen.readable()) return stored;
      const denied = new Set(stored);
      const upgraded = deferredSkillDeny(known.filter((n) => typeof n === 'string' && n && !denied.has(n)));
      this.setDefaultSkillDeny(upgraded);
      return upgraded;
    },
    setDefaultSkillDeny(list) {
      const map = this._load();
      const clean = Array.isArray(list)
        ? [...new Set(list.filter((s) => typeof s === 'string' && s))]
        : [];
      const e = map['*'] || {};
      e.denySkills = clean;
      map['*'] = e;
      this._save(map);
    },
    getDefaultBuiltinDeny() {
      const e = this._load()['*'];
      if (e && Array.isArray(e.denyBuiltins)) {
        return [...new Set(e.denyBuiltins.filter((a) => BUILTIN_AGENTS.includes(a)))];
      }
      return DEFAULT_BUILTIN_DENY_FLOOR.slice();
    },
    setDefaultBuiltinDeny(list) {
      const map = this._load();
      const clean = Array.isArray(list)
        ? [...new Set(list.filter((a) => BUILTIN_AGENTS.includes(a)))]
        : [];
      const e = map['*'] || {};
      e.denyBuiltins = clean;
      map['*'] = e;
      this._save(map);
    },
  };


  const agentLibrary = {
    _file(name) { return confineOrThrow(AGENTS_DIR, `${name}.md`, 'agent name'); },
    list() {
      let files;
      try { files = fs.readdirSync(AGENTS_DIR); }
      catch { return []; }
      const out = [];
      for (const f of files) {
        if (!f.endsWith('.md')) continue;
        try {
          const raw = fs.readFileSync(path.join(AGENTS_DIR, f), 'utf-8');
          const { meta, body } = parseAgentFrontmatter(raw);
          // Identity is the filename stem (canonical: raw()/remove() and
          // agentMd all use it). Frontmatter `name` stays purely
          // informational/portable (it matters when a file is copied into a
          // real .claude/agents dir, but clodex never keys off it).
          const name = f.replace(/\.md$/, '');
          out.push({
            name,
            description: meta.description || '',
            model: meta.model || '',
            tools: meta.tools || '',
            disallowedTools: meta.disallowedTools || '',
            file: f, meta, body,
          });
        } catch { /* skip unreadable/garbled file */ }
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    // Scope-filtered view of list() for the OFFER surfaces (Agents popover, the
    // Edit Session agents catalog): only items visible to the given
    // { session, workspace } context. list() itself stays unfiltered so the
    // library DRAWER keeps showing everything. Same per-item shape as list().
    listFor(ctx) {
      return this.list().filter((a) => visibleTo(a.meta, ctx || {}));
    },
    raw(name) {
      try { return fs.readFileSync(this._file(name), 'utf-8'); } catch { return null; }
    },
    save(name, content) {
      if (!AGENT_NAME_RE.test(name)) throw new Error(`invalid agent name: ${name}`);
      ensureDir(AGENTS_DIR);
      atomicWriteFileSync(this._file(name), String(content ?? ''));
      return this.list();
    },
    remove(name) {
      // _file() is resolved OUTSIDE the try on purpose: a refused NAME must
      // propagate, while a missing FILE stays silent (delete is idempotent).
      // Folding both into one catch is what made a rejected name and a
      // successful delete return the same value.
      const file = this._file(name);
      try { fs.unlinkSync(file); } catch {}
      return this.list();
    },
  };

  const skillLibrary = {
    _file(name) { return confineOrThrow(SKILLS_LIB_DIR, `${name}.md`, 'skill name'); },
    list() {
      let files;
      try { files = fs.readdirSync(SKILLS_LIB_DIR); }
      catch { return []; }
      const out = [];
      for (const f of files) {
        if (!f.endsWith('.md')) continue;
        try {
          const raw = fs.readFileSync(path.join(SKILLS_LIB_DIR, f), 'utf-8');
          const { meta } = parseSkillFrontmatter(raw);
          const name = f.replace(/\.md$/, '');
          out.push({ name, description: meta.description || '', content: raw, file: f });
        } catch { /* skip unreadable */ }
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    listFor(ctx) {
      return this.list().filter((s) => visibleTo(parseSkillFrontmatter(s.content).meta, ctx || {}));
    },
    raw(name) {
      try { return fs.readFileSync(this._file(name), 'utf-8'); } catch { return null; }
    },
    save(name, content) {
      if (!AGENT_NAME_RE.test(name)) throw new Error(`invalid skill name: ${name}`);
      ensureDir(SKILLS_LIB_DIR);
      atomicWriteFileSync(this._file(name), String(content ?? ''));
      return this.list();
    },
    remove(name) {
      // _file() is resolved OUTSIDE the try on purpose: a refused NAME must
      // propagate, while a missing FILE stays silent (delete is idempotent).
      // Folding both into one catch is what made a rejected name and a
      // successful delete return the same value.
      const file = this._file(name);
      try { fs.unlinkSync(file); } catch {}
      return this.list();
    },
  };

  const execLibrary = {
    _file(name) { return confineOrThrow(EXEC_DIR, `${name}.json`, 'exec command name'); },
    list() {
      let files;
      try { files = fs.readdirSync(EXEC_DIR); }
      catch { return []; }
      const out = [];
      for (const f of files) {
        if (!f.endsWith('.json')) continue;
        try {
          const obj = JSON.parse(fs.readFileSync(path.join(EXEC_DIR, f), 'utf-8'));
          if (!obj || typeof obj !== 'object') continue;
          out.push(execRowOf(f.replace(/\.json$/, ''), obj));
        } catch { /* skip unreadable/garbled file */ }
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    raw(name) {
      try { return fs.readFileSync(this._file(name), 'utf-8'); } catch { return null; }
    },
    save(name, content) {
      if (!AGENT_NAME_RE.test(name)) throw new Error(`invalid exec command name: ${name}`);
      ensureDir(EXEC_DIR);
      atomicWriteFileSync(this._file(name), String(content ?? ''));
      return this.list();
    },
    remove(name) {
      // _file() is resolved OUTSIDE the try on purpose: a refused NAME must
      // propagate, while a missing FILE stays silent (delete is idempotent).
      // Folding both into one catch is what made a rejected name and a
      // successful delete return the same value.
      const file = this._file(name);
      try { fs.unlinkSync(file); } catch {}
      return this.list();
    },
  };

  const mcpLibrary = {
    _file(name) {
      const err = mcpNameError(name);
      if (err) throw new Error(err);
      return confineOrThrow(MCP_DIR, `${name}.json`, 'MCP server name');
    },
    list() {
      let files;
      try { files = fs.readdirSync(MCP_DIR); }
      catch { return []; }
      const out = [];
      for (const f of files) {
        if (!f.endsWith('.json')) continue;
        const name = f.replace(/\.json$/, '');
        if (mcpNameError(name)) continue;
        try {
          const entry = JSON.parse(fs.readFileSync(path.join(MCP_DIR, f), 'utf-8'));
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
          out.push({
            name,
            entry,
            type: typeof entry.type === 'string' ? entry.type : 'stdio',
            description: typeof entry.description === 'string' ? entry.description : '',
            secrets: secretRefs(entry),
            file: f,
          });
        } catch {}
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    raw(name) {
      try { return fs.readFileSync(this._file(name), 'utf-8'); } catch { return null; }
    },
    save(name, content) {
      const file = this._file(name);
      const entry = typeof content === 'string' ? JSON.parse(content) : content;
      const check = validateMcpEntry(entry);
      if (!check.ok) throw new Error(`invalid MCP server ${name}: ${check.errors.join('; ')}`);
      ensureDir(MCP_DIR);
      atomicWriteFileSync(file, JSON.stringify(entry, null, 2));
      return this.list();
    },
    remove(name) {
      const file = this._file(name);
      try { fs.unlinkSync(file); } catch {}
      return this.list();
    },
  };

  // Ids must be pure lowercase base36 with no separators: a
  // `[agent:remind cancel <id>]` token has to satisfy the scheduler's ID_RE
  // ([a-z0-9]+). `nextFireAt` is null for oncompact (event-driven, no timer);
  // this store does no timing — it mints id + createdAt and round-trips fields.
  // `ticket` is the optional `for <id>` binding: present only on bound records,
  // and what the scheduler's cancelForTicket selects on when a ticket is
  // accepted or cancelled.
  const reminders = {
    _load() {
      const r = readStoreJson(REMINDERS_FILE, Array.isArray);
      this._unreadable = r.state === 'unreadable';
      return (r.state === 'ok' && Array.isArray(r.value)) ? r.value.filter(isPlainObject) : [];
    },
    _save(entries) {
      if (this._unreadable) refuseUnreadable(REMINDERS_FILE);
      try {
        atomicWriteFileSync(REMINDERS_FILE, JSON.stringify(entries, null, 2));
        this._saveFailing = false;
        return true;
      } catch (e) {
        if (!this._saveFailing) console.error('reminders save failed:', e);
        this._saveFailing = true;
        return false;
      }
    },
    _mintId(all) {
      for (let i = 0; i < 50; i++) {
        const id = Math.random().toString(36).slice(2, 8);
        if (id && !all.some((r) => r.id === id)) return id;
      }
      return Date.now().toString(36).slice(-6);
    },
    list() { return this._load(); },
    listForAgent(agent) {
      return this._load().filter((r) => r.agent === agent);
    },
    add({ agent, kind, spec, body = '', nextFireAt = null, ticket = null, by = null, born = null }) {
      const all = this._load();
      const id = this._mintId(all);
      const rec = {
        id, agent, kind, spec, body,
        nextFireAt: (typeof nextFireAt === 'number' ? nextFireAt : null),
        createdAt: Date.now(),
        lastFiredAt: null,
        // Present only when bound. A conditional spread rather than a null
        // field: every unbound record stays byte-identical to what this store
        // wrote before bindings existed, so the on-disk file does not churn.
        ...(ticket ? { ticket } : {}),
        ...(by ? { by } : {}),
        ...(typeof born === 'number' ? { born } : {}),
      };
      all.push(rec);
      if (!this._save(all)) throw new Error('reminders.json could not be written');
      return rec;
    },
    remove(id) {
      const all = this._load();
      const next = all.filter((r) => r.id !== id);
      if (next.length === all.length) return false;
      return this._save(next);
    },
    markFired(id, firedAtMs, nextFireAt) {
      const all = this._load();
      const rec = all.find((r) => r.id === id);
      if (!rec) return false;
      rec.lastFiredAt = firedAtMs;
      rec.nextFireAt = (typeof nextFireAt === 'number' ? nextFireAt : null);
      return this._save(all);
    },
    markArmed(id, armed, firedAtMs = null) {
      const all = this._load();
      const rec = all.find((r) => r.id === id);
      if (!rec) return false;
      rec.armed = !!armed;
      if (typeof firedAtMs === 'number') rec.lastFiredAt = firedAtMs;
      this._save(all);
      return true;
    },
    get(id) { return this._load().find((r) => r.id === id) || null; },
    renameAgent(agent, newAgent) {
      const all = this._load();
      const mine = all.filter((r) => r.agent === agent);
      if (!mine.length) return 0;
      for (const r of mine) r.agent = newAgent;
      this._save(all);
      return mine.length;
    },
    removeForAgent(agent) {
      const all = this._load();
      const next = all.filter((r) => r.agent !== agent);
      const n = all.length - next.length;
      if (n) this._save(next);
      return n;
    },
  };

  const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const misfires = {
    file: MISFIRES_FILE,
    _lines: null,
    _readLines() {
      let raw;
      try { raw = fs.readFileSync(MISFIRES_FILE, 'utf-8'); } catch { return []; }
      return raw.split('\n').filter(Boolean);
    },
    append({ ts, agent, kind, intent, sub, detail, turnBytes, ctxTokens, sinceCompact } = {}) {
      if (!MISFIRE_KINDS.includes(kind) || typeof agent !== 'string' || !agent) return false;
      const row = {
        ts: numOrNull(ts) ?? Date.now(),
        agent,
        kind,
        intent: String(intent || ''),
        ...(sub ? { sub: String(sub) } : {}),
        detail: String(detail == null ? '' : detail).slice(0, MISFIRE_DETAIL_MAX),
        turnBytes: numOrNull(turnBytes),
        ctxTokens: numOrNull(ctxTokens),
        sinceCompact: numOrNull(sinceCompact),
      };
      try {
        fs.appendFileSync(MISFIRES_FILE, JSON.stringify(row) + '\n', { mode: 0o600 });
      } catch (e) {
        if (log) log.warn?.('stores', `intent-misfires append failed: ${(e && e.message) || e}`);
        return false;
      }
      this._lines = this._lines === null ? this._readLines().length : this._lines + 1;
      if (this._lines > MISFIRE_PRUNE_AT) {
        const keep = this._readLines().slice(-MISFIRE_KEEP);
        try {
          atomicWriteFileSync(MISFIRES_FILE, keep.join('\n') + '\n');
          this._lines = keep.length;
        } catch (e) {
          if (log) log.warn?.('stores', `intent-misfires prune failed: ${(e && e.message) || e}`);
        }
      }
      return true;
    },
    list() {
      const out = [];
      for (const line of this._readLines()) {
        try { out.push(JSON.parse(line)); } catch {}
      }
      return out;
    },
  };

  const CLOSE_STATES = new Set(['answered', 'withdrawn', 'superseded', 'handled']);
  const SEAT_CLOSE_STATES = new Set(['withdrawn', 'superseded']);
  const CLOSE_REASON_MAX = 200;
  const idText = (v) => (typeof v === 'string' && v ? v : null);
  function raiserOf(r) {
    if (!r || typeof r !== 'object' || !idText(r.seat)) return null;
    return { seat: r.seat, team: idText(r.team), teamRoot: idText(r.teamRoot), born: Number.isFinite(r.born) ? r.born : null };
  }
  const NOTE_AUTHORS = ['host', 'agent', 'peer', 'plugin', 'assistant'];
  function actorOf(by) {
    if (!by || typeof by !== 'object') return null;
    if (by.kind === 'operator') return { kind: 'operator' };
    if (by.kind !== 'seat' || !idText(by.seat)) return null;
    return { kind: 'seat', seat: by.seat, team: idText(by.team), ...(by.onBehalf === true ? { onBehalf: true } : {}) };
  }
  function applyClose(rec, { state, by, reason, at }) {
    if (rec.closedAt != null) return { ok: true, already: true };
    const history = Array.isArray(rec.history) ? rec.history : [];
    const reopened = history.reduce((m, e) => (e && e.event === 'reopen' && Number.isFinite(e.at) && e.at > m ? e.at : m), -Infinity);
    if (at < reopened) return { ok: false, code: 'reopened' };
    const why = String(reason == null ? '' : reason).split('\n')[0].trim().slice(0, CLOSE_REASON_MAX);
    rec.closedAt = at;
    rec.closedState = state;
    rec.closedBy = by;
    rec.closedReason = why;
    rec.history = [...history, { event: 'close', at, state, by, reason: why }];
    return { ok: true };
  }

  const notifications = {
    _listeners: [],
    onChange(fn) {
      if (typeof fn === 'function') this._listeners.push(fn);
    },
    _emit(payload) {
      for (const fn of this._listeners) {
        try { fn(payload); } catch {}
      }
    },
    _load() {
      const r = readStoreJson(NOTIFICATIONS_FILE, Array.isArray);
      this._unreadable = r.state === 'unreadable';
      return (r.state === 'ok' && Array.isArray(r.value)) ? r.value.filter(isPlainObject) : [];
    },
    _save(entries) {
      if (this._unreadable) refuseUnreadable(NOTIFICATIONS_FILE);
      try {
        atomicWriteFileSync(NOTIFICATIONS_FILE, JSON.stringify(entries, null, 2));
        return true;
      } catch (e) { console.error('notifications save failed:', e); return false; }
    },
    _mintId(all) {
      for (let i = 0; i < 50; i++) {
        const id = Math.random().toString(36).slice(2, 8);
        if (id && !all.some((n) => n.id === id)) return id;
      }
      return Date.now().toString(36).slice(-6);
    },
    list() { return this._load(); },
    page({ limit = 30, before = null } = {}) {
      const raw = limit == null ? NaN : Number(limit);
      const n = Number.isFinite(raw) ? Math.max(1, Math.min(200, Math.floor(raw))) : 30;
      const cut = Number.isFinite(before);
      const kept = [];
      const all = this._load();
      for (let i = 0; i < all.length; i++) {
        if (cut && !(all[i].createdAt < before)) continue;
        kept.push({ rec: all[i], i });
      }
      kept.sort((a, b) => (b.rec.createdAt - a.rec.createdAt) || (b.i - a.i));
      return { items: kept.slice(0, n).map((e) => e.rec), hasMore: kept.length > n };
    },
    add({ from, workspaceId = null, body = '', sourceId = null, kind = null, ask = false, raisedBy = null, author = null }) {
      const all = this._load();
      const src = typeof sourceId === 'string' && sourceId ? sourceId : null;
      if (src) {
        const seen = all.find((n) => n.sourceId === src);
        if (seen) return { ...seen, dup: true };
      }
      const id = this._mintId(all);
      const rec = {
        id, from,
        workspaceId: (workspaceId == null ? null : String(workspaceId)),
        body: String(body == null ? '' : body),
        createdAt: Date.now(),
        readAt: null,
        ...(NOTE_AUTHORS.includes(author) ? { author } : {}),
        ...(src ? { sourceId: src } : {}),
        ...(typeof kind === 'string' && kind ? { kind } : {}),
        ...(ask === true ? { ask: true } : {}),
        ...(raiserOf(raisedBy) ? { raisedBy: raiserOf(raisedBy) } : {}),
      };
      all.push(rec);
      if (!this._save(all)) throw new Error('notifications.json could not be written');
      this._emit({ kind: 'added', id: rec.id, unread: this.unreadCount(), note: rec });
      return rec;
    },
    markRead(id) {
      const all = this._load();
      const rec = all.find((n) => n.id === id);
      if (!rec) return false;
      if (rec.readAt == null) {
        rec.readAt = Date.now();
        this._save(all);
        this._emit({ kind: 'read', id, unread: this.unreadCount() });
      }
      return true;
    },
    markAllRead() {
      const all = this._load();
      const now = Date.now();
      let count = 0;
      for (const n of all) { if (n.readAt == null) { n.readAt = now; count++; } }
      if (count) {
        this._save(all);
        this._emit({ kind: 'read-all', unread: this.unreadCount() });
      }
      return count;
    },
    remove(id) {
      const all = this._load();
      const next = all.filter((n) => n.id !== id);
      if (next.length === all.length) return false;
      this._save(next);
      this._emit({ kind: 'removed', id, unread: this.unreadCount() });
      return true;
    },
    markReplied(id, reply) {
      const all = this._load();
      const rec = all.find((n) => n.id === id);
      if (!rec) return false;
      const now = Date.now();
      if (rec.readAt == null) rec.readAt = now;
      rec.repliedAt = now;
      rec.reply = String(reply == null ? '' : reply);
      if (rec.ask === true) applyClose(rec, { state: 'answered', by: { kind: 'operator' }, reason: '', at: now });
      if (!this._save(all)) throw new Error('notifications.json could not be written');
      this._emit({ kind: 'replied', id, unread: this.unreadCount() });
      return rec;
    },
    close(id, { state, by, reason = '', at = Date.now() } = {}) {
      if (!CLOSE_STATES.has(state)) return { ok: false, code: 'bad-state' };
      const actor = actorOf(by);
      if (!actor) return { ok: false, code: 'bad-actor' };
      if (actor.kind === 'seat' && !SEAT_CLOSE_STATES.has(state)) return { ok: false, code: 'operator-only' };
      const all = this._load();
      const rec = all.find((n) => n.id === id);
      if (!rec) return { ok: false, code: 'unknown' };
      const r = applyClose(rec, { state, by: actor, reason, at });
      if (!r.ok || r.already) return { ...r, note: rec };
      if (!this._save(all)) throw new Error('notifications.json could not be written');
      this._emit({ kind: 'closed', id, unread: this.unreadCount() });
      return { ok: true, note: rec };
    },
    handled(id, reason = '') {
      return this.close(id, { state: 'handled', by: { kind: 'operator' }, reason });
    },
    hostHandled(id, line) {
      const all = this._load();
      const rec = all.find((n) => n.id === id);
      if (!rec) return { ok: false, code: 'unknown' };
      const at = Date.now();
      const r = applyClose(rec, { state: 'handled', by: { kind: 'host' }, reason: line, at });
      if (!r.ok || r.already) return { ...r, note: rec };
      rec.body = `${rec.body}\n${line}`;
      if (rec.readAt == null) rec.readAt = at;
      if (!this._save(all)) throw new Error('notifications.json could not be written');
      this._emit({ kind: 'closed', id, unread: this.unreadCount() });
      return { ok: true, note: rec };
    },
    reopen(id, { at = Date.now() } = {}) {
      const all = this._load();
      const rec = all.find((n) => n.id === id);
      if (!rec) return { ok: false, code: 'unknown' };
      if (rec.closedAt == null) return { ok: true, already: true, note: rec };
      const history = Array.isArray(rec.history) ? rec.history : [];
      rec.history = [...history, { event: 'reopen', at, by: { kind: 'operator' } }];
      for (const k of ['closedAt', 'closedState', 'closedBy', 'closedReason']) delete rec[k];
      if (!this._save(all)) throw new Error('notifications.json could not be written');
      this._emit({ kind: 'reopened', id, unread: this.unreadCount() });
      return { ok: true, note: rec };
    },
    unreadCount() { return this._load().reduce((n, r) => n + (r.readAt == null ? 1 : 0), 0); },
  };

  // This file holds SECRETS (peer auth tokens). Every write we make lands 0600
  // via atomicWriteFileSync; the check catches a file that arrived some other
  // way (restore, copy off another machine, stray chmod -R). Warn, don't fail.
  // Checked once per process on purpose: _load runs on every settings read, and
  // a statSync per read is a syscall per read for a file that is 0600 normally.
  let uiSettingsModeChecked = false;
  function warnUiSettingsMode() {
    if (uiSettingsModeChecked) return;
    uiSettingsModeChecked = true;
    try {
      const mode = fs.statSync(UI_SETTINGS_FILE).mode & 0o777;
      if (mode & 0o077) {
        console.warn(`ui-settings.json is mode ${mode.toString(8)} — peer tokens are group/world-readable; run: chmod 600 ${UI_SETTINGS_FILE}`);
      }
    } catch {}
  }

  let uiSettingsQuarantineOnDisk = null;
  function uiSettingsQuarantined() {
    if (quarantinedFiles.has(UI_SETTINGS_FILE)) return true;
    if (uiSettingsQuarantineOnDisk === null) {
      const prefix = `${path.basename(UI_SETTINGS_FILE)}.corrupt-`;
      try { uiSettingsQuarantineOnDisk = fs.readdirSync(userDataPath).some((n) => n.startsWith(prefix)); } catch { uiSettingsQuarantineOnDisk = false; }
    }
    return uiSettingsQuarantineOnDisk;
  }

  const uiSettings = {
    _load() {
      const r = readStoreJson(UI_SETTINGS_FILE, isPlainObject);
      this._unreadable = r.state === 'unreadable';
      if (r.state !== 'ok') {
        return (r.state === 'absent' && !uiSettingsQuarantined())
          ? defaultUiSettings()
          : { ...defaultUiSettings(), terminalReports: sanitizeTerminalReports({}) };
      }
      try {
        const raw = r.value;
        warnUiSettingsMode();
        // Bound BEFORE the object literal so the migration below cannot reach
        // it by accident: `peerShellEnabled` must read `raw.peers`, and having
        // the sanitized array under a different name is what makes the wrong
        // read a visible substitution rather than an invisible one.
        const peers = sanitizePeers(raw?.peers) ?? defaultUiSettings().peers;
        return {
          statusline: {
            claude: Array.isArray(raw?.statusline?.claude) ? raw.statusline.claude : defaultUiSettings().statusline.claude,
            claudeCommand: typeof raw?.statusline?.claudeCommand === 'string' ? raw.statusline.claudeCommand : '',
            codex: Array.isArray(raw?.statusline?.codex) ? raw.statusline.codex : defaultUiSettings().statusline.codex,
          },
          proxyEnabled: typeof raw?.proxyEnabled === 'boolean' ? raw.proxyEnabled : DEFAULT_UI_SETTINGS.proxyEnabled,
          proxyUrl: typeof raw?.proxyUrl === 'string' ? raw.proxyUrl : DEFAULT_UI_SETTINGS.proxyUrl,
          lastCustomProxyUrl: typeof raw?.lastCustomProxyUrl === 'string' ? raw.lastCustomProxyUrl : DEFAULT_UI_SETTINGS.lastCustomProxyUrl,
          wirescopeDir: typeof raw?.wirescopeDir === 'string' ? raw.wirescopeDir : DEFAULT_UI_SETTINGS.wirescopeDir,
          wirescopePort: Number.isInteger(raw?.wirescopePort) ? raw.wirescopePort : DEFAULT_UI_SETTINGS.wirescopePort,
          wirescopeAutoClear: sanitizeAutoClear(raw?.wirescopeAutoClear),
          wirescopeBodyAge: bodyAgeFromRaw(raw),
          wirescopeSessionAge: sanitizeSessionAge(raw?.wirescopeSessionAge),
          compactOnResume: typeof raw?.compactOnResume === 'boolean' ? raw.compactOnResume : DEFAULT_UI_SETTINGS.compactOnResume,
          ctxReminderThresholds: sanitizeCtxThresholds(raw?.ctxReminderThresholds),
          memoryWatch: typeof raw?.memoryWatch === 'boolean' ? raw.memoryWatch : DEFAULT_UI_SETTINGS.memoryWatch,
          contextHints: typeof raw?.contextHints === 'boolean' ? raw.contextHints : DEFAULT_UI_SETTINGS.contextHints,
          semanticHints: typeof raw?.semanticHints === 'boolean' ? raw.semanticHints : DEFAULT_UI_SETTINGS.semanticHints,
          selectionHints: typeof raw?.selectionHints === 'boolean' ? raw.selectionHints : DEFAULT_UI_SETTINGS.selectionHints,
          voiceSubmit: typeof raw?.voiceSubmit === 'boolean' ? raw.voiceSubmit : DEFAULT_UI_SETTINGS.voiceSubmit,
          // A blank or non-string phrase resolves to the DEFAULT, never to '':
          // an empty trigger matches the end of every composer, so the value
          // that disarms the feature is `voiceSubmit`, never the phrase.
          voiceSubmitPhrase: (typeof raw?.voiceSubmitPhrase === 'string' && raw.voiceSubmitPhrase.trim())
            ? raw.voiceSubmitPhrase.trim()
            : DEFAULT_UI_SETTINGS.voiceSubmitPhrase,
          speakReplies: typeof raw?.speakReplies === 'boolean' ? raw.speakReplies : DEFAULT_UI_SETTINGS.speakReplies,
          // Blank resolves to the DEFAULT rather than to '', which would be an
          // empty `-v` argument. NOT validated against the installed set here:
          // `say` substitutes the system voice for an unknown name and still
          // speaks, and a read that rejected an uninstalled name would silence
          // the feature instead of degrading it.
          speakVoice: (typeof raw?.speakVoice === 'string' && raw.speakVoice.trim())
            ? raw.speakVoice.trim()
            : DEFAULT_UI_SETTINGS.speakVoice,
          speakRate: sanitizeSpeakRate(raw?.speakRate),
          terminalReports: sanitizeTerminalReports(raw),
          terminalRemote: TERMINAL_REMOTE.includes(raw?.terminalRemote) ? raw.terminalRemote : 'off',
          ...sanitizeSpillFlags(raw),
          defaultSessionMode: SESSION_MODES.includes(raw?.defaultSessionMode) ? raw.defaultSessionMode : DEFAULT_UI_SETTINGS.defaultSessionMode,
          discoverOnStartup: typeof raw?.discoverOnStartup === 'boolean' ? raw.discoverOnStartup : DEFAULT_UI_SETTINGS.discoverOnStartup,
          messagesMovedHint: raw?.messagesMovedHint === true,
          recentCwds: Array.isArray(raw?.recentCwds) ? raw.recentCwds.filter((c) => typeof c === 'string').slice(0, 12) : defaultUiSettings().recentCwds,
          recentCwdsByWorkspace: sanitizeRecentCwdsByWorkspace(raw?.recentCwdsByWorkspace) || {},
          theme: THEME_KEYS.includes(raw?.theme) ? raw.theme : DEFAULT_UI_SETTINGS.theme,
          terminalWebgl: raw?.terminalWebgl === true,
          transcriptPane: typeof raw?.transcriptPane === 'boolean' ? raw.transcriptPane : DEFAULT_UI_SETTINGS.transcriptPane,
          transcriptPaneMode: raw?.transcriptPaneMode === 'internals' ? 'internals' : 'conversation',
          showThinking: typeof raw?.showThinking === 'boolean' ? raw.showThinking : DEFAULT_UI_SETTINGS.showThinking,
          sidebarWidth: clampSidebarWidth(raw?.sidebarWidth),
          sidebarFolded: raw?.sidebarFolded === true,
          sidePaneWidth: sanitizeSidePaneWidth(raw?.sidePaneWidth),
          dockSplit: sanitizeDockSplit(raw?.dockSplit),
          remoteEnabled: typeof raw?.remoteEnabled === 'boolean' ? raw.remoteEnabled : DEFAULT_UI_SETTINGS.remoteEnabled,
          remotePort: Number.isInteger(raw?.remotePort) ? raw.remotePort : DEFAULT_UI_SETTINGS.remotePort,
          remoteBasePath: coerceRemoteBasePath(raw?.remoteBasePath) ?? DEFAULT_UI_SETTINGS.remoteBasePath,
          // `raw.peers`, NOT `peers` — see legacyShellGrant. The sanitized
          // array no longer carries `shellAllowed`.
          //
          // Keyed on the key's PRESENCE, not on its type: a junk value must
          // resolve to `false`, never fall through to the legacy source. "This
          // value is malformed, so go ask the old storage" is a rule that means
          // nothing today (shellCapGranted demands `=== true`) and would mean
          // something the first time a reader relaxes that.
          peerShellEnabled: (raw && typeof raw === 'object' && 'peerShellEnabled' in raw)
            ? raw.peerShellEnabled === true
            : legacyShellGrant(raw?.peers),
          boxOffer: sanitizeBoxOffer(raw?.boxOffer),
          suiteRunner: sanitizeSuiteRunner(raw?.suiteRunner),
          accountAuto: sanitizeAccountAuto(raw?.accountAuto),
          idlePauseHours: sanitizeIdlePauseHours(raw?.idlePauseHours),
          idlePauseDeclined: sanitizeIdlePauseDeclined(raw?.idlePauseDeclined),
          idlePauseAuto: raw?.idlePauseAuto === true,
          parkWakeHours: sanitizeParkWakeHours(raw?.parkWakeHours),
          dmStore: sanitizeDmStore(raw?.dmStore),
          peers,
          peerAttached: sanitizePeerAttached(raw?.peerAttached) ?? {},
          peerVisible: sanitizePeerVisible(raw?.peerVisible) ?? {},
          peerControlled: sanitizePeerControlled(raw?.peerControlled) ?? {},
          peerWebOpen: sanitizePeerWebOpen(raw?.peerWebOpen) ?? {},
          boxes: sanitizeBoxes(raw?.boxes) ?? defaultUiSettings().boxes,
          lastRebootAt: Number.isFinite(raw?.lastRebootAt) ? raw.lastRebootAt : DEFAULT_UI_SETTINGS.lastRebootAt,
          hostHoldFreeAt: Number.isFinite(raw?.hostHoldFreeAt) ? raw.hostHoldFreeAt : DEFAULT_UI_SETTINGS.hostHoldFreeAt,
          pendingRebootNotice: sanitizeRebootNotice(raw?.pendingRebootNotice),
          plugins: sanitizePlugins(raw?.plugins) ?? defaultUiSettings().plugins,
        };
      } catch { return defaultUiSettings(); }
    },
    get() {
      const s = this._load();
      const warn = (m) => console.warn(m);
      s.wirescopePort = resolveWirescopePort(s, process.env, warn);
      s.remotePort = resolveRemotePort(s, process.env, warn);
      s.remoteBasePath = resolveRemoteBasePathSetting(s, process.env, warn);
      s.proxyUrl = resolveProxyUrl(s, process.env, warn);
      return s;
    },
    set(partial) {
      const cur = this._load();
      if (this._unreadable) refuseUnreadable(UI_SETTINGS_FILE);
      const next = {
        statusline: {
          claude: partial?.statusline?.claude ?? cur.statusline.claude,
          claudeCommand: partial?.statusline?.claudeCommand ?? cur.statusline.claudeCommand,
          codex: partial?.statusline?.codex ?? cur.statusline.codex,
        },
        proxyEnabled: partial?.proxyEnabled ?? cur.proxyEnabled,
        proxyUrl: partial?.proxyUrl ?? cur.proxyUrl,
        lastCustomProxyUrl: partial?.lastCustomProxyUrl ?? cur.lastCustomProxyUrl,
        wirescopeDir: partial?.wirescopeDir ?? cur.wirescopeDir,
        wirescopePort: partial?.wirescopePort ?? cur.wirescopePort,
        wirescopeAutoClear: sanitizeAutoClear(partial?.wirescopeAutoClear ?? cur.wirescopeAutoClear),
        wirescopeBodyAge: sanitizeClearAge(partial?.wirescopeBodyAge ?? cur.wirescopeBodyAge),
        wirescopeSessionAge: sanitizeSessionAge(partial?.wirescopeSessionAge ?? cur.wirescopeSessionAge),
        compactOnResume: partial?.compactOnResume ?? cur.compactOnResume,
        // Merged per row, not replaced: Preferences saves only the baseline, and a
        // whole-object write would silently discard a per-model override the UI
        // does not surface. A row is removed by sending it explicitly as null.
        ctxReminderThresholds: partial?.ctxReminderThresholds === undefined
          ? cur.ctxReminderThresholds
          : sanitizeCtxThresholds({ ...cur.ctxReminderThresholds, ...partial.ctxReminderThresholds }),
        memoryWatch: typeof partial?.memoryWatch === 'boolean' ? partial.memoryWatch : cur.memoryWatch,
        contextHints: partial?.contextHints ?? cur.contextHints,
        semanticHints: partial?.semanticHints ?? cur.semanticHints,
        selectionHints: partial?.selectionHints ?? cur.selectionHints,
        voiceSubmit: typeof partial?.voiceSubmit === 'boolean' ? partial.voiceSubmit : cur.voiceSubmit,
        // Key ABSENT means "no opinion" and keeps the current value; key present
        // and BLANK is the operator clearing the field, which Preferences offers
        // as the way back to the default. Collapsing those two makes that
        // promise false — the custom phrase survives the clear and reappears.
        voiceSubmitPhrase: typeof partial?.voiceSubmitPhrase === 'string'
          ? (partial.voiceSubmitPhrase.trim() || DEFAULT_UI_SETTINGS.voiceSubmitPhrase)
          : cur.voiceSubmitPhrase,
        speakReplies: typeof partial?.speakReplies === 'boolean' ? partial.speakReplies : cur.speakReplies,
        // Same absent-vs-blank split as voiceSubmitPhrase: absent keeps the
        // current value, blank is the operator clearing the field back to the
        // default.
        speakVoice: typeof partial?.speakVoice === 'string'
          ? (partial.speakVoice.trim() || DEFAULT_UI_SETTINGS.speakVoice)
          : cur.speakVoice,
        // Absent keeps the current value; anything present goes through the same
        // clamp the read uses, so a junk write cannot land a rate that reads
        // back as itself and is then SPOKEN at — `say` accepts any integer and
        // narrates at 5 wpm without complaint.
        speakRate: partial?.speakRate === undefined ? cur.speakRate : sanitizeSpeakRate(partial.speakRate),
        // Validated on the way IN, not just on the way out: an unrecognised
        // string written here would read back as itself, and every gate
        // downstream compares against a literal — so `'On'` would silently mean
        // neither 'all' nor 'off' and disclosure would depend on a typo.
        terminalReports: TERMINAL_REPORTS.includes(partial?.terminalReports) ? partial.terminalReports : cur.terminalReports,
        terminalRemote: TERMINAL_REMOTE.includes(partial?.terminalRemote) ? partial.terminalRemote : cur.terminalRemote,
        spillTickets: typeof partial?.spillTickets === 'boolean' ? partial.spillTickets : cur.spillTickets,
        spillMessages: typeof partial?.spillMessages === 'boolean' ? partial.spillMessages : cur.spillMessages,
        spillProse: typeof partial?.spillProse === 'boolean' ? partial.spillProse : cur.spillProse,
        defaultSessionMode: SESSION_MODES.includes(partial?.defaultSessionMode) ? partial.defaultSessionMode : cur.defaultSessionMode,
        discoverOnStartup: partial?.discoverOnStartup ?? cur.discoverOnStartup,
        messagesMovedHint: partial?.messagesMovedHint === true || cur.messagesMovedHint === true,
        recentCwds: Array.isArray(partial?.recentCwds) ? partial.recentCwds.filter((c) => typeof c === 'string').slice(0, 12) : cur.recentCwds,
        recentCwdsByWorkspace: sanitizeRecentCwdsByWorkspace(partial?.recentCwdsByWorkspace) || cur.recentCwdsByWorkspace,
        theme: THEME_KEYS.includes(partial?.theme) ? partial.theme : cur.theme,
        terminalWebgl: typeof partial?.terminalWebgl === 'boolean' ? partial.terminalWebgl : cur.terminalWebgl,
        transcriptPane: typeof partial?.transcriptPane === 'boolean' ? partial.transcriptPane : cur.transcriptPane,
        transcriptPaneMode: TRANSCRIPT_PANE_MODES.includes(partial?.transcriptPaneMode) ? partial.transcriptPaneMode : cur.transcriptPaneMode,
        showThinking: typeof partial?.showThinking === 'boolean' ? partial.showThinking : cur.showThinking,
        sidebarWidth: clampSidebarWidth(partial?.sidebarWidth ?? cur.sidebarWidth),
        sidebarFolded: typeof partial?.sidebarFolded === 'boolean' ? partial.sidebarFolded : cur.sidebarFolded,
        sidePaneWidth: (partial && 'sidePaneWidth' in partial) ? sanitizeSidePaneWidth(partial.sidePaneWidth) : cur.sidePaneWidth,
        dockSplit: (partial && 'dockSplit' in partial) ? sanitizeDockSplit(partial.dockSplit) : cur.dockSplit,
        remoteEnabled: partial?.remoteEnabled ?? cur.remoteEnabled,
        remotePort: Number.isInteger(partial?.remotePort) ? partial.remotePort : cur.remotePort,
        remoteBasePath: (partial && 'remoteBasePath' in partial)
          ? (partial.remoteBasePath == null || !String(partial.remoteBasePath).trim()
            ? ''
            : (coerceRemoteBasePath(partial.remoteBasePath) ?? cur.remoteBasePath))
          : cur.remoteBasePath,
        // Booleans only: `cur` already carries the migrated value, so a junk
        // partial must not be able to write a non-boolean that reads back as
        // itself and makes the grant depend on truthiness.
        peerShellEnabled: typeof partial?.peerShellEnabled === 'boolean' ? partial.peerShellEnabled : cur.peerShellEnabled,
        boxOffer: (partial && 'boxOffer' in partial)
          ? (partial.boxOffer === null ? null : (sanitizeBoxOffer(partial.boxOffer) ?? cur.boxOffer))
          : cur.boxOffer,
        suiteRunner: (partial && 'suiteRunner' in partial)
          ? (partial.suiteRunner === null ? null : (sanitizeSuiteRunner(partial.suiteRunner) ?? cur.suiteRunner))
          : cur.suiteRunner,
        accountAuto: (partial && 'accountAuto' in partial) ? sanitizeAccountAuto(partial.accountAuto) : cur.accountAuto,
        idlePauseHours: (partial && 'idlePauseHours' in partial) ? sanitizeIdlePauseHours(partial.idlePauseHours) : cur.idlePauseHours,
        idlePauseDeclined: (partial && 'idlePauseDeclined' in partial) ? sanitizeIdlePauseDeclined(partial.idlePauseDeclined) : cur.idlePauseDeclined,
        idlePauseAuto: (partial && 'idlePauseAuto' in partial) ? partial.idlePauseAuto === true : cur.idlePauseAuto,
        parkWakeHours: (partial && 'parkWakeHours' in partial) ? sanitizeParkWakeHours(partial.parkWakeHours) : cur.parkWakeHours,
        dmStore: (partial && 'dmStore' in partial) ? sanitizeDmStore(partial.dmStore) : cur.dmStore,
        peers: sanitizePeers(partial?.peers, cur.peers) ?? cur.peers,
        peerAttached: sanitizePeerAttached(partial?.peerAttached) ?? cur.peerAttached,
        peerVisible: sanitizePeerVisible(partial?.peerVisible) ?? cur.peerVisible,
        peerControlled: sanitizePeerControlled(partial?.peerControlled) ?? cur.peerControlled,
        peerWebOpen: sanitizePeerWebOpen(partial?.peerWebOpen) ?? cur.peerWebOpen,
        boxes: sanitizeBoxes(partial?.boxes ?? cur.boxes) ?? cur.boxes,
        lastRebootAt: Number.isFinite(partial?.lastRebootAt) ? partial.lastRebootAt : cur.lastRebootAt,
        hostHoldFreeAt: Number.isFinite(partial?.hostHoldFreeAt) ? partial.hostHoldFreeAt : cur.hostHoldFreeAt,
        // null is a REAL value here (the one-shot clear), so undefined-means-keep
        // can't use the Number.isFinite pattern — key the merge on presence.
        pendingRebootNotice: (partial && 'pendingRebootNotice' in partial)
          ? sanitizeRebootNotice(partial.pendingRebootNotice)
          : cur.pendingRebootNotice,
        // WHOLE-BAG replace, not a merge: every writer already spreads the
        // current bag, and merging here would make a deletion unrepresentable.
        plugins: (partial && 'plugins' in partial)
          ? (sanitizePlugins(partial.plugins) ?? cur.plugins)
          : cur.plugins,
      };
      try {
        atomicWriteFileSync(UI_SETTINGS_FILE, JSON.stringify(next, null, 2));
      } catch (e) { console.error('ui-settings save failed:', e); }
      return {
        ...next,
        wirescopePort: resolveWirescopePort(next, process.env),
        remotePort: resolveRemotePort(next, process.env),
        remoteBasePath: resolveRemoteBasePathSetting(next, process.env),
        proxyUrl: resolveProxyUrl(next, process.env),
      };
    },
  };

  const skillsSeen = {
    list() {
      const r = readStoreJson(SKILLS_SEEN_FILE, Array.isArray);
      this._unreadable = r.state === 'unreadable';
      if (r.state !== 'ok' || !Array.isArray(r.value)) return [];
      return [...new Set(r.value.filter((s) => typeof s === 'string' && s))].sort();
    },
    readable() {
      this.list();
      return !this._unreadable && !quarantinedFiles.has(SKILLS_SEEN_FILE);
    },
    record(names) {
      if (!Array.isArray(names) || !names.length) return this.list();
      const cur = this.list();
      const next = [...new Set([...cur, ...names.filter((s) => typeof s === 'string' && s)])].sort();
      if (next.length === cur.length) return cur;
      if (this._unreadable) refuseUnreadable(SKILLS_SEEN_FILE);
      try {
        atomicWriteFileSync(SKILLS_SEEN_FILE, JSON.stringify(next, null, 2));
      } catch (e) { console.error('skills-seen save failed:', e); }
      return next;
    },
  };

  const setupMarker = {
    read() {
      let raw;
      try { raw = JSON.parse(fs.readFileSync(SETUP_FILE, 'utf-8')); } catch { return { done: false }; }
      if (!raw || typeof raw !== 'object' || typeof raw.completedAt !== 'string') return { done: false };
      return { done: true, choice: raw.choice, completedAt: raw.completedAt };
    },
    write({ choice, version } = {}) {
      const body = {
        completedAt: new Date().toISOString(),
        version: typeof version === 'string' ? version : '',
        choice: SETUP_CHOICES.includes(choice) ? choice : 'skipped',
      };
      atomicWriteFileSync(SETUP_FILE, JSON.stringify(body, null, 2));
      return body;
    },
  };

  // A `workspace:`-scoped skill/agent keys off the workspace DISPLAY name, so a
  // rename must rewrite those files in the same motion or they orphan. Exact
  // match on the trimmed old name — the same comparison visibleTo makes.
  function renameWorkspaceScope(oldName, newName) {
    const from = String(oldName == null ? '' : oldName).trim();
    const to = String(newName == null ? '' : newName).trim();
    if (!from || from === to) return 0;
    if (/[\r\n\u2028\u2029]/.test(to) || (to.startsWith('"') && to.endsWith('"')) || (to.startsWith("'") && to.endsWith("'"))) {
      if (log) log.warn?.('stores', `refusing to rescope library files to workspace name ${JSON.stringify(to)}: frontmatter cannot hold it`);
      return 0;
    }
    let count = 0;
    for (const dir of [AGENTS_DIR, SKILLS_LIB_DIR]) {
      let files;
      try { files = fs.readdirSync(dir); } catch { continue; }
      for (const f of files) {
        if (!f.endsWith('.md')) continue;
        const p = path.join(dir, f);
        let raw;
        try { raw = fs.readFileSync(p, 'utf-8'); } catch { continue; }
        // Only the leading frontmatter fence carries scope; never touch the body.
        const fence = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
        if (!fence) continue;
        const block = fence[0];
        const nextBlock = block.replace(/^(\s*workspace:\s*)(.*)$/m, (whole, pre, val) => {
          let v = val.trim();
          if ((v.startsWith('"') && v.endsWith('"')) ||
              (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
          return v === from ? `${pre}${to}` : whole;
        });
        if (nextBlock === block) continue;
        try {
          atomicWriteFileSync(p, nextBlock + raw.slice(block.length));
          count++;
        } catch { /* leave the file as-is on a write error */ }
      }
    }
    return count;
  }

  // Version-stamped reconciliation against .seed-state.json, so an upgrade
  // replaces an UNEDITED shipped copy and leaves an edited one stranded:
  //   dest absent           -> copy, stamp shippedHash.
  //   present + stamped     -> overwrite only if sha256(dest) === stamp AND
  //                            shippedHash !== stamp; else leave it.
  // A dest that matches NEITHER its stamp nor the shipped bytes is STRANDED:
  // permanently off the upgrade path. That is correct for an operator edit and
  // wrong for a stale shipped copy, and a hash mismatch cannot tell the two
  // apart -- so it is reported, never repaired (see the branch for why).
  // Best-effort: a failed read/copy is logged and skipped, never thrown.
  const SEED_SRC = resourcesDir || path.join(__dirname, 'resources', 'library');
  const SKILLS_SEED_SRC = skillsResourcesDir || path.join(__dirname, 'resources', 'skills');
  const AGENTS_SEED_SRC = path.join(SEED_SRC, 'agents');
  const SEED_STATE_NAME = '.seed-state.json';
  const SEED_ADOPTED_PREFIX = 'adopted:';
  // Sibling of .seed-state.json, deliberately NOT a reserved key inside it:
  // .seed-state.json is documented as a flat relPath -> hash map, and a reserved
  // key would have to be skipped by every present and future consumer of it. The
  // walk iterates the SOURCE root, so a file existing only under destRoot is
  // never visited and needs no skip.
  const SEED_REPORT_NAME = '.seed-report.json';
  // Cannot collide with a session name (the name grammar has no space), so the
  // inbox drawer's path links resolve as an ordinary miss rather than against
  // some unrelated live seat.
  const SEED_REPORT_FROM = 'Clodex library';
  const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  function probeSeedWritable(dest) {
    try { fs.accessSync(dest, fs.constants.W_OK); return true; }
    catch (e) {
      if (log) log.info?.('seed', `not writable, left to its owner: ${dest} (${e && e.code})`);
      return false;
    }
  }
  const writable = seedWritable || probeSeedWritable;
  function seedRoot(srcRoot, destRoot, rootLabel) {
    let src;
    try { src = fs.statSync(srcRoot); } catch { return; } // no seed tree shipped
    if (!src.isDirectory()) return;
    const statePath = path.join(destRoot, SEED_STATE_NAME);
    let state = {};
    try { state = JSON.parse(fs.readFileSync(statePath, 'utf-8')) || {}; }
    catch { state = {}; } // absent or corrupt -> conservative empty manifest
    if (typeof state !== 'object' || Array.isArray(state)) state = {};
    let changed = false;
    const stranded = [];
    const stack = [''];
    while (stack.length) {
      const rel = stack.pop();
      const absSrc = path.join(srcRoot, rel);
      let entries;
      try { entries = fs.readdirSync(absSrc, { withFileTypes: true }); }
      catch (e) { if (log) log.info?.('seed', `readdir skipped ${rel} (${e && e.message})`); continue; }
      for (const ent of entries) {
        const childRel = path.join(rel, ent.name);
        if (ent.isDirectory()) { stack.push(childRel); continue; }
        if (!ent.isFile()) continue;
        if (ent.name === SEED_STATE_NAME) continue;
        const dest = path.join(destRoot, childRel);
        try {
          const srcBytes = fs.readFileSync(path.join(srcRoot, childRel));
          const shippedHash = sha256(srcBytes);
          if (!fs.existsSync(dest)) {
            ensureDir(path.dirname(dest));
            atomicWriteFileSync(dest, srcBytes);
            state[childRel] = shippedHash; changed = true;
            continue;
          }
          const stamped = state[childRel];
          const destHash = sha256(fs.readFileSync(dest));
          if (stamped === undefined || (typeof stamped === 'string' && stamped.startsWith(SEED_ADOPTED_PREFIX))) {
            if (destHash === shippedHash) {
              state[childRel] = shippedHash; changed = true;
            } else if (writable(dest)) {
              if (stamped === undefined) { state[childRel] = SEED_ADOPTED_PREFIX + destHash; changed = true; }
              stranded.push({ rel: childRel, shippedHash });
            }
            continue;
          }
          if (destHash === stamped) {
            if (shippedHash !== stamped) {
              atomicWriteFileSync(dest, srcBytes);
              state[childRel] = shippedHash; changed = true;
            }
          } else if (shippedHash !== stamped) {
            // Diverged from the stamp AND the ship moved on: every future
            // update to this file is withheld, silently and forever. Two
            // causes produce this exact hash shape -- a real operator edit,
            // and a stale shipped copy whose stamp ran ahead of it -- and
            // overwriting on the second would destroy config on the first.
            // Nothing here can distinguish them (the bytes are all we have,
            // and the packaged app ships resources/ WITHOUT .git, so shipped
            // history is unavailable exactly where operators run). So repair
            // only the case that writes no content, and report the rest.
            if (destHash === shippedHash) {
              // Live already IS the shipped bytes; only the stamp lags, so
              // converging it destroys nothing and is what puts a
              // hand-repaired file back on the upgrade path for the NEXT ship.
              state[childRel] = shippedHash; changed = true;
            } else if (writable(dest)) {
              stranded.push({ rel: childRel, shippedHash });
            }
          }
        } catch (e) {
          if (log) log.info?.('seed', `copy skipped ${childRel} (${e && e.message})`);
        }
      }
    }
    stranded.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    // Two channels, two cadences, because the two failure modes are opposite.
    // The log is the forensic record and is cheap, so it restates the whole
    // stranded set every run. The operator inbox INTERRUPTS, and the steady
    // state here is a file that is correct to leave alone -- the measured
    // real-world instance is genuine operator config needing no action -- so it
    // fires only when a shipped update is withheld that was not withheld
    // before. Keying that on the SHIPPED hash (not on the file's presence in
    // the set) is what makes it fire again when the ship next moves.
    // Scope coupling, deliberate and worth knowing: this dedupe token lives
    // under registryDir while the inbox it gates lives under userData. Two
    // hosts pointed at different CLODEX_DATA_DIRs therefore share the token but
    // not the channel, so the second one records an announcement the operator
    // never saw. Defaults put both on the same path, so this is a note, not a
    // move -- the file's location is settled.
    const reportPath = path.join(destRoot, SEED_REPORT_NAME);
    let reported = {};
    try { reported = JSON.parse(fs.readFileSync(reportPath, 'utf-8')) || {}; }
    catch { reported = {}; } // absent or corrupt -> announce, never swallow
    if (typeof reported !== 'object' || Array.isArray(reported)) reported = {};
    // Rebuilt from the CURRENT stranded set, never merged into what was read: a
    // file that stops being stranded must LOSE its entry, or stranding again
    // later at the same shipped hash would be silently never announced.
    const nextReport = {};
    for (const s of stranded) nextReport[s.rel] = s.shippedHash;

    if (stranded.length) {
      const rels = stranded.map((s) => s.rel);
      // Takes the count because the two channels carry different SETS: the log
      // restates every stranded file, the note lists only the fresh ones. A
      // single string built from `rels` says "them" in a note listing one file.
      const advice = (n) => `If you edited ${n > 1 ? 'them' : 'it'} deliberately, nothing needs doing. To take the shipped version instead, copy yours aside first, then delete ${n > 1 ? 'them' : 'it'} under ${destRoot} and relaunch.`;
      const fixIt = advice(rels.length);
      // warn, not info: a withheld upgrade was invisible for 8 days and 20
      // shipped revisions once, and the silence WAS the bug.
      if (log) log.warn?.('seed', `${stranded.length} ${rootLabel} file(s) differ from the shipped copy, and Clodex has no record of writing their current contents, so they will never receive shipped updates: ${rels.join(', ')}. ${fixIt}`);
      const fresh = stranded.filter((s) => reported[s.rel] !== s.shippedHash);
      if (fresh.length && notifications) {
        // Recording a hash as announced is a promise that the operator was
        // told, and only a note that survived to disk keeps it. On any doubt the hash is NOT advanced, so
        // the next launch retries: the same "announce, never swallow" direction
        // the corrupt-state read above takes, for the same reason.
        let delivered = false;
        try {
          const rec = notifications.add({
            from: SEED_REPORT_FROM,
            author: 'host',
            workspaceId: null,
            body: `A shipped update is being withheld from ${fresh.length} ${rootLabel} file(s) under ${destRoot}, because each differs from the shipped copy, and Clodex has no record of writing its current contents:\n\n${fresh.map((s) => s.rel).join('\n')}\n\n${advice(fresh.length)}`,
          });
          delivered = !!(rec && notifications.list().some((n) => n.id === rec.id));
        } catch (e) { if (log) log.info?.('seed', `inbox note skipped (${e && e.message})`); }
        if (!delivered) {
          if (log) log.warn?.('seed', 'the inbox note was not written, so the report state is left for the next launch to retry');
          // Carry the PREVIOUS token forward (or drop the key when there was
          // none), so an undelivered announcement is never banked.
          for (const s of fresh) {
            if (reported[s.rel] === undefined) delete nextReport[s.rel];
            else nextReport[s.rel] = reported[s.rel];
          }
        }
      }
    }
    // Write only on a real change, so the healthy case (nothing stranded, no
    // report file) never creates one.
    const reportKeys = Object.keys(nextReport);
    const reportSame = reportKeys.length === Object.keys(reported).length
      && reportKeys.every((k) => reported[k] === nextReport[k]);
    if (!reportSame) {
      try { ensureDir(destRoot); atomicWriteFileSync(reportPath, JSON.stringify(nextReport, null, 2)); }
      catch (e) { if (log) log.info?.('seed', `report state write skipped (${e && e.message})`); }
    }
    if (changed) {
      try { ensureDir(destRoot); atomicWriteFileSync(statePath, JSON.stringify(state, null, 2)); }
      catch (e) { if (log) log.info?.('seed', `state write skipped (${e && e.message})`); }
    }
  }

  function isHomeRegistry(dir) {
    const home = path.resolve(os.homedir(), '.clodex');
    if (path.resolve(dir) === home) return true;
    try { return fs.realpathSync(dir) === fs.realpathSync(home); } catch { return false; }
  }

  function seedLibraryDefaults() {
    // Safety net, NOT a substitute for the registryDir seam (t359): under
    // `node --test`, refuse to seed the operator's real home. The suite seeded
    // the live library from whatever branch happened to be checked out, and a
    // future caller that forgets the seam would silently do it again. A test
    // that means to exercise seeding passes a temp registryDir, so this only
    // ever fires on the path that is already a mistake.
    //
    // Keys on whatever homedir() says NOW, so a test that fakes HOME and then
    // passes a registryDir matching it (terminal-reports-pref does) has its
    // seeding silently suppressed — expect an unseeded library there rather
    // than debugging it as a seed bug.
    if (process.env.NODE_TEST_CONTEXT
        && isHomeRegistry(registryDir)) {
      // Optional-call: several initStores callers pass {info, error} only, so a
      // bare log.warn would make the safety net itself the crash.
      if (log) log.warn?.('stores', 'refusing to seed the real ~/.clodex under node --test; pass seams.registryDir');
      return;
    }
    seedRoot(SEED_SRC, path.join(registryDir, 'library'), 'library');
    seedRoot(SKILLS_SEED_SRC, SKILLS_LIB_DIR, 'skills');
    seedRoot(AGENTS_SEED_SRC, AGENTS_DIR, 'agents');
  }

  // Holds secret VALUES at rest: every write chmods 0600. Reads NEVER mask (the
  // pure merge needs the values) — masking is an IPC-layer concern.
  const UNSAFE_SCOPE = new Set(['__proto__', 'constructor', 'prototype']);
  const safeScope = (scope) => scope === 'global' || !UNSAFE_SCOPE.has(String(scope));

  const envScopes = {
    _load() {
      const r = readStoreJson(ENV_SCOPES_FILE, isPlainObject);
      this._unreadable = r.state === 'unreadable';
      const obj = r.value;
      if (r.state !== 'ok' || !obj || typeof obj !== 'object' || Array.isArray(obj)) return { global: {}, workspaces: {}, seeded: [] };
      return {
        global: (obj.global && typeof obj.global === 'object' && !Array.isArray(obj.global)) ? obj.global : {},
        workspaces: (obj.workspaces && typeof obj.workspaces === 'object' && !Array.isArray(obj.workspaces)) ? obj.workspaces : {},
        seeded: Array.isArray(obj.seeded) ? obj.seeded.filter((k) => typeof k === 'string') : [],
      };
    },
    _save(data) {
      if (this._unreadable) refuseUnreadable(ENV_SCOPES_FILE);
      try {
        atomicWriteFileSync(ENV_SCOPES_FILE, JSON.stringify(data, null, 2));
        try { fs.chmodSync(ENV_SCOPES_FILE, 0o600); } catch { /* best-effort */ }
      } catch (e) {
        console.error('env-scopes save failed:', e);
        throw e;
      }
    },
    getScope(scope) {
      if (!safeScope(scope)) return {};
      const data = this._load();
      if (scope === 'global') return data.global || {};
      return Object.hasOwn(data.workspaces, scope) ? data.workspaces[scope] : {};
    },
    all() { return this._load(); },
    set(scope, key, value, secret) {
      if (!safeScope(scope)) throw new Error(`invalid scope "${scope}"`);
      const err = envKeyError(key, value);
      if (err) throw new Error(err);
      const data = this._load();
      const target = scope === 'global'
        ? data.global
        : (Object.hasOwn(data.workspaces, scope) && data.workspaces[scope] ? data.workspaces[scope] : (data.workspaces[scope] = {}));
      target[key] = { value: String(value == null ? '' : value), secret: secret === true };
      this._save(data);
    },
    remove(scope, key) {
      if (!safeScope(scope)) return;
      const data = this._load();
      if (scope === 'global') {
        delete data.global[key];
      } else if (Object.hasOwn(data.workspaces, scope) && data.workspaces[scope] && typeof data.workspaces[scope] === 'object') {
        delete data.workspaces[scope][key];
        if (!Object.keys(data.workspaces[scope]).length) delete data.workspaces[scope];
      }
      this._save(data);
    },
    removeWorkspace(workspaceId) {
      if (!safeScope(workspaceId)) return;
      const data = this._load();
      if (Object.hasOwn(data.workspaces, workspaceId)) {
        delete data.workspaces[workspaceId];
        this._save(data);
      }
    },
  };

  const ENV_DEFAULTS_SRC = envDefaultsFile || path.join(__dirname, 'resources', 'env-defaults.json');

  function platformAppDataDir() {
    const home = os.homedir();
    if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support');
    if (process.platform === 'win32') return process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  }

  function refuseEnvWriteUnderTest() {
    const envDir = path.resolve(path.dirname(ENV_SCOPES_FILE));
    if (process.env.NODE_TEST_CONTEXT
        && path.dirname(envDir) === path.resolve(platformAppDataDir())
        && path.basename(envDir).toLowerCase() === 'clodex') {
      if (log) log.warn?.('stores', 'refusing to seed env defaults into the real userData under node --test; pass a temp userDataPath');
      return true;
    }
    return false;
  }

  function seedEnvDefaults() {
    if (refuseEnvWriteUnderTest()) return;
    const defaults = loadEnvDefaults(ENV_DEFAULTS_SRC);
    const data = envScopes._load();
    const { writes, seeded } = planEnvSeed({ defaults, global: data.global || {}, seeded: data.seeded });
    if (!writes.length && seeded.length === (data.seeded || []).length) return;
    data.global = data.global || {};
    for (const { key, value } of writes) data.global[key] = { value, secret: false };
    data.seeded = seeded;
    envScopes._save(data);
  }

  const envDefaults = {
    list() { return loadEnvDefaults(ENV_DEFAULTS_SRC); },
    restore() {
      if (refuseEnvWriteUnderTest()) return;
      const shipped = new Set(Object.keys(loadEnvDefaults(ENV_DEFAULTS_SRC)));
      const data = envScopes._load();
      data.seeded = (data.seeded || []).filter((k) => !shipped.has(k));
      envScopes._save(data);
      seedEnvDefaults();
    },
  };

  migratePromptsJson(); // one-shot: prompts.json -> library/prompts/append/*.md
  migrateTemplatesJson(); // one-shot: templates.json -> library/templates/*.json
  seedLibraryDefaults();
  try {
    seedEnvDefaults();
  } catch (e) {
    if (log) log.warn?.('stores', `env defaults not seeded: ${(e && e.message) || e}`);
  }

  return {
    persistence, templates, workspaces, promptLibrary,
    agentDefaults, agentLibrary, skillLibrary, execLibrary, mcpLibrary, reminders, misfires, notifications, uiSettings,
    envScopes, envDefaults, setupMarker, skillsSeen,
    renameWorkspaceScope,
  };
}

module.exports = { initStores, publicPeer, PEER_SECRET_KEYS, sanitizeSandbox, sanitizeSuiteRunner, sanitizeIdlePauseHours, sanitizeIdlePauseDeclined, execRowOf, SETUP_CHOICES, MISFIRE_KINDS, MISFIRE_KEEP, MISFIRE_PRUNE_AT };
