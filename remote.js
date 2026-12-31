
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { atomicWriteFileSync } = require('./fs-util');

const crypto = require('crypto');
const { relayVersionOk, isQualifiedSender, isDoneTaskEnvelope, isSandboxEnvelope } = require('./relay-protocol');
const { isAgentType } = require('./cli-adapters');
const { makeTokenGate, isLoopbackHost, originRefusal, originMismatch } = require('./auth-token');
const { validSocketPath } = require('./web-socket-path');
const { isClientToken, READ_VERBS: OP_READ_VERBS, ACT_VERBS: OP_ACT_VERBS } = require('./operator-clients');
const { statusText: opStatusText, OP_RE, TEXT_MAX: OP_TEXT_MAX } = require('./operator-ops');
const { FINGERPRINT_RE: HOLD_FINGERPRINT_RE } = require('./permission-holds');
const { ticketTitle, ticketInFlight } = require('./tickets-store');
const { BOX_ID_RE } = require('./sandbox');
const { maskSecrets } = require('./log-mask');
const { IMPORT_CHUNK_MAX } = require('./seat-import');
const { validateSeatImages, SEAT_IMAGE_MAX, SEAT_IMAGE_MAX_BYTES } = require('./seat-images');
const { kernelStartTime } = require('./stream-seat');
const { DM_REF_RE } = require('./intent-registry');
const { annotate: annotateNote } = require('./open-requests');
const { isReservedSeatName, isCliConfigSeatName, reservedSeatError } = require('./pending-store');
const { isReservedSenderName, reservedSenderError } = require('./system-senders');
const { sanitizeWireOffers, wireOffers, OFFERS_WIRE_VERSION } = require('./box-offer');
const { suiteDispatch, suiteRoute } = require('./suite-dispatch');
const { SUITE_DESK_V, CALL_ID_RE: SUITE_CALL_ID_RE, SUITE_DESK_REPLY_MAX } = require('./suite-desk');

const BOOT_ID = String(process.pid) + ':' + kernelStartTime(process.pid);

function parseJsonObject(body) {
  let msg;
  try { msg = JSON.parse(body); } catch { return null; }
  return msg && typeof msg === 'object' ? msg : null;
}

function decodeSeg(s) {
  try { return decodeURIComponent(s); } catch { return null; }
}

function bearerOf(req) {
  const m = /^Bearer\s+(.+)$/i.exec((req.headers && req.headers['authorization']) || '');
  return m ? m[1] : null;
}

const PHONE_SESSIONS_FILE = 'phone-sessions.json';
const PHONE_SESSIONS_MAX = 50;
const PHONE_SESSION_COOKIE = 'clodex_remote_session_';
const sessionMac = (token, id) => crypto.createHmac('sha256', String(token)).update(String(id), 'utf8').digest('hex');

function phoneSessionCookieOf(req, port) {
  const cookie = (req.headers && req.headers['cookie']) || '';
  const re = new RegExp(`(?:^|;\\s*)${PHONE_SESSION_COOKIE}${port}=([^;]+)`);
  const m = re.exec(cookie);
  return m ? m[1] : null;
}

function hashListHas(list, hex) {
  const probe = Buffer.from(hex, 'utf8');
  let hit = false;
  for (const h of list) {
    const b = Buffer.from(String(h), 'utf8');
    if (b.length === probe.length && crypto.timingSafeEqual(b, probe)) hit = true;
  }
  return hit;
}

function peerForm(req, provided) {
  let q = null;
  try { q = new URL(req.url, 'http://localhost').searchParams.get('token'); } catch { q = null; }
  if (q) return false;
  const b = bearerOf(req);
  return b != null ? !isClientToken(b) && b === provided : provided == null;
}

const REMOTE_BASE_PATH_ENV = 'CLODEX_REMOTE_BASE_PATH';
const DEFAULT_REMOTE_BASE_PATH = '';
const BASE_PATH_SEGMENT_RE = /^(?!\.+$)[A-Za-z0-9._~-]+$/;
const basePathWarned = new Set();

function coerceRemoteBasePath(value) {
  if (value == null) return null;
  let s = String(value).trim();
  if (!s) return null;
  if (s.startsWith('/')) s = s.slice(1);
  if (s.endsWith('/')) s = s.slice(0, -1);
  if (s === '') return null;
  const segments = s.split('/');
  if (!segments.every((seg) => BASE_PATH_SEGMENT_RE.test(seg))) return null;
  return `/${segments.join('/')}`;
}

function resolveRemoteBasePath(value, warn, fallback = DEFAULT_REMOTE_BASE_PATH) {
  if (value == null) return fallback;
  const raw = String(value);
  if (!raw.trim()) return fallback;
  const base = coerceRemoteBasePath(raw);
  if (base != null) return base;
  const mark = JSON.stringify([REMOTE_BASE_PATH_ENV, raw, fallback]);
  if (typeof warn === 'function' && !basePathWarned.has(mark)) {
    basePathWarned.add(mark);
    try {
      warn(`${REMOTE_BASE_PATH_ENV} is not a mount path like /c or /i/phone — keeping ${fallback || 'no prefix'}`);
    } catch {}
  }
  return fallback;
}

function resolveRemoteBasePathSetting(settings, env = process.env, warn) {
  const settled = coerceRemoteBasePath(settings ? settings.remoteBasePath : null)
    ?? DEFAULT_REMOTE_BASE_PATH;
  return resolveRemoteBasePath(env ? env[REMOTE_BASE_PATH_ENV] : null, warn, settled);
}

const RESOURCES = [
  { name: 'sessions', singular: 'session', scope: 'workspace', verbs: ['list', 'get', 'delete'], subresources: { transcript: ['get'], query: ['post'], attach: ['get'], control: ['post'], input: ['post'], resize: ['post'], dm: ['post'], restart: ['post'], args: ['get', 'patch'], skills: ['get', 'patch'], sleep: ['post'], wake: ['post'], memory: ['get'], 'memory/profile': ['get', 'put', 'patch', 'delete'], 'client-token': ['put'], describe: ['get'] } },
  { name: 'workspaces', singular: 'workspace', scope: 'node', verbs: ['list'] },
  { name: 'peers', singular: 'peer', scope: 'node', verbs: ['list', 'get'] },
  { name: 'teams', singular: 'team', scope: 'node', verbs: ['list', 'get'] },
  { name: 'tickets', singular: 'ticket', scope: 'team', verbs: ['list', 'get'] },
  { name: 'sandboxes', singular: 'sandbox', scope: 'node', verbs: ['list', 'get'] },
  { name: 'agents', singular: 'agent', scope: 'node', verbs: ['list', 'get'] },
  { name: 'docs', singular: 'doc', scope: 'node', verbs: ['list', 'get'] },
  { name: 'worktrees', singular: 'worktree', scope: 'node', verbs: ['list'] },
  { name: 'catalogs', singular: 'catalogs', scope: 'node', verbs: ['get'] },
  { name: 'node/logs', singular: 'node/logs', scope: 'node', verbs: ['get'] },
  { name: 'offers', singular: 'offers', scope: 'node', verbs: ['list'] },
  { name: 'testjobs', singular: 'testjobs', scope: 'node', verbs: ['list'], subresources: { output: ['get'] } },
  { name: 'testjobs/slots', singular: 'testjobs/slots', scope: 'node', verbs: ['post'] },
  { name: 'testjobs/exclusive', singular: 'testjobs/exclusive', scope: 'node', verbs: ['post'] },
  { name: 'testjobs/box-args', singular: 'testjobs/box-args', scope: 'node', verbs: ['post'] },
];

const RESOURCES_VERSION = 9;

const RESOURCE_CALLBACK = {
  'node/logs': '_nodeLogFile',
  workspaces: '_listWorkspaces',
  peers: '_listPeers',
  teams: '_listTeams',
  tickets: '_listTickets',
  sandboxes: '_listSandboxes',
  agents: '_listAgents',
  docs: '_listDocs',
  worktrees: '_listWorktrees',
  catalogs: '_getCatalogs',
  offers: '_listOffers',
  testjobs: '_listTestjobs',
  'testjobs/slots': '_setTestjobSlots',
  'testjobs/exclusive': '_setTestjobExclusive',
  'testjobs/box-args': '_setTestjobBoxArgs',
};

const SUBRESOURCE_CALLBACK = {
  testjobs: { output: '_readTestjobOutput' },
  sessions: {
    attach: '_getAttachInfo',
    control: '_sendInput',
    input: '_sendInput',
    resize: '_resizePty',
    dm: '_send',
    restart: '_restartSession',
    args: { get: '_getSessionArgs', patch: '_setSessionArgs' },
    skills: { get: '_getSkillCatalog', patch: '_setSessionSkills' },
    sleep: '_sleepSession',
    wake: '_wakeSession',
    memory: '_exportMemory',
    'memory/profile': { get: '_getProfile', put: '_setProfile', patch: '_setProfile', delete: '_deleteProfile' },
    'client-token': '_setClientToken',
    describe: '_describeSession',
  },
};

const VERB_CALLBACK = {
  sessions: { delete: '_killSession' },
};

const NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const TICKET_ID_RE = /^t\d+$/;
const OP_V1_PREFIX = '/api/op/v1/';
const OP_TEAM_FIELDS = Object.freeze(['name', 'lead', 'sandboxed', 'roles', 'roster', 'activity', 'version']);

function opTeamView(row) {
  const out = {};
  for (const k of OP_TEAM_FIELDS) if (row && row[k] !== undefined) out[k] = row[k];
  return out;
}

const BOARD_FIELDS = Object.freeze(['id', 'team', 'state', 'assignee', 'role', 'spec', 'report', 'events', 'reworkReasons', 'createdAt', 'startedAt', 'closedAt', 'acceptedAt', 'closedOut', 'mergeWaiting', 'loopStep', 'round', 'reworkRound', 'verdict', 'parked']);
const BOARD_STUB_FIELDS = Object.freeze(['id', 'team', 'state', 'assignee', 'parked']);
const BOARD_MERGE_WAITS = Object.freeze(['suite-in-flight', 'queued', 'testing-candidate', 'merging', 'trunk-held']);
const BOARD_RECENT_CLOSED = 40;
const BOARD_MAX_BYTES = 768 * 1024;
const BOARD_RESERVE_BYTES = 256;
const BOARD_TEXT_KEEP = 8 * 1024;
const BOARD_TEXT_FLOOR = 256;
const BOARD_TAIL_KEEP = 3;
const BOARD_ROW_OVERHEAD = 512;
const BOARD_CUT_MARK = '… [cut]';

function boardRow(t) {
  const out = {};
  for (const k of BOARD_FIELDS) if (t[k] !== undefined) out[k] = t[k];
  return out;
}

function boardClosed(t) {
  if (t.state === 'cancelled') return true;
  if (t.state !== 'done') return false;
  if (t.closedOut) return true;
  return !ticketInFlight(t) && !BOARD_MERGE_WAITS.includes(t.mergeWaiting);
}

function headBytesOf(text, cap) {
  const s = String(text);
  if (Buffer.byteLength(s) <= cap) return s;
  return Buffer.from(s).subarray(0, cap).toString('utf8').replace(/\uFFFD$/, '') + BOARD_CUT_MARK;
}

function cutBoardText(row, keep, tail = Infinity) {
  const out = { ...row };
  for (const k of ['spec', 'report']) if (typeof out[k] === 'string') out[k] = headBytesOf(out[k], keep);
  if (Array.isArray(out.events) && out.events.length > tail) out.events = out.events.slice(-tail);
  if (Array.isArray(out.reworkReasons)) {
    out.reworkReasons = out.reworkReasons.slice(-tail).map((r) => (r && typeof r === 'object' && typeof r.reason === 'string' ? { ...r, reason: headBytesOf(r.reason, keep) } : r));
  }
  return out;
}

function stubBoardRow(row) {
  const out = {};
  for (const k of BOARD_STUB_FIELDS) if (row[k] !== undefined) out[k] = row[k];
  if (typeof row.spec === 'string') out.spec = headBytesOf(row.spec.split('\n')[0], BOARD_TEXT_FLOOR);
  return out;
}

function closedStamp(t) {
  for (const k of ['closedAt', 'acceptedAt', 'createdAt']) {
    const v = t[k];
    const n = typeof v === 'number' ? v : (typeof v === 'string' ? Date.parse(v) : NaN);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

const boardSizeOf = (row) => Buffer.byteLength(JSON.stringify(row)) + 1;
const boardSizeSum = (rows) => rows.reduce((n, row) => n + boardSizeOf(row), 0);

function fitOpenRows(open, budget) {
  let rows = open;
  let used = boardSizeSum(rows);
  if (used <= budget) return { rows, used };
  const keep = Math.max(BOARD_TEXT_FLOOR, Math.min(BOARD_TEXT_KEEP, Math.floor((budget / open.length - BOARD_ROW_OVERHEAD) / (3 + BOARD_TAIL_KEEP))));
  rows = open.map((row) => cutBoardText(row, keep, BOARD_TAIL_KEEP));
  used = boardSizeSum(rows);
  if (used <= budget) return { rows, used };
  rows = rows.map(stubBoardRow);
  used = boardSizeSum(rows);
  while (used > budget && rows.length) used -= boardSizeOf(rows.pop());
  return { rows, used };
}

function boardAnswer(rows, { maxBytes = BOARD_MAX_BYTES, recent = BOARD_RECENT_CLOSED } = {}) {
  const all = (rows || []).filter((t) => t && typeof t === 'object');
  const open = [];
  const closed = [];
  for (const t of all) (boardClosed(t) ? closed : open).push(boardRow(t));
  closed.sort((a, b) => closedStamp(b) - closedStamp(a));
  const budget = maxBytes - BOARD_RESERVE_BYTES;
  const fitted = fitOpenRows(open, budget);
  const tickets = fitted.rows.slice();
  let used = fitted.used;
  let kept = 0;
  for (const row of closed) {
    if (kept >= recent) break;
    let n = boardSizeOf(row);
    let out = row;
    if (used + n > budget) { out = cutBoardText(row, BOARD_TEXT_KEEP, BOARD_TAIL_KEEP); n = boardSizeOf(out); }
    if (used + n > budget) continue;
    used += n;
    kept += 1;
    tickets.push(out);
  }
  return { tickets, total: all.length, truncated: all.length - tickets.length };
}
const TESTJOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const DM_CLIENT_RE = /^[a-z][a-z0-9-]{0,15}$/;
const DM_REF_MAX = 128;
const DM_CLIENT_REF_RE = new RegExp(`^[A-Za-z0-9._:-]{1,${DM_REF_MAX}}$`);
const REPLY_STATUS = { empty: 400, 'too-long': 400, 'not-replyable': 400, unknown: 404 };
const ASSISTANT_STATUS = { off: 404, invalid: 400, empty: 400, 'too-large': 413, disabled: 409, 'read-only': 409, disposed: 409, error: 500 };
const TICKET_STATES = ['open', 'done', 'cancelled', 'all'];
const MAX_BODY = 64 * 1024;          // matches the IPC message cap
const DM_MAX_BODY = SEAT_IMAGE_MAX * Math.ceil(SEAT_IMAGE_MAX_BYTES / 3) * 4 + MAX_BODY;
const ASSISTANT_MAX_BODY = 4 * MAX_BODY;
const IMPORT_ID_RE = /^[0-9a-f]{16}$/;
const CONTENT_RANGE_RE = /^bytes\s+(\d+)-(\d+)\/\*$/i;
const SSE_HEARTBEAT_MS = 25000;
const DM_AWAIT_MAX_MS = 60000;
const ATTACH_MAX_BUFFERED = 4 * 1024 * 1024;
const RESIZE_DEBOUNCE_MS = 80;

const NODE_LOG_TAIL_BYTES = 1024 * 1024;
const NODE_LOG_MAX_LINES = 500;

function readLogTail(fs, file, limit) {
  let fd = null;
  try {
    const size = fs.statSync(file).size;
    const start = Math.max(0, size - NODE_LOG_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fd = fs.openSync(file, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString('utf-8', 0, bytesRead);
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    const lines = text.split('\n').filter((l) => l !== '');
    return lines.slice(-limit).map(maskSecrets);
  } catch {
    return [];
  } finally {
    if (fd != null) { try { fs.closeSync(fd); } catch {} }
  }
}

const QUERY_ERROR_STATUS = { outside: 403, 'not-found': 404, gone: 410, 'not-a-file': 400, unreadable: 500 };

function queryErrorStatus(out) {
  return (out && QUERY_ERROR_STATUS[out.code]) || 404;
}

class RemoteServer {
  constructor({ port, host, basePath, warn, pagePath, getSessions, getSession, listWorkspaces, getTranscript, send, restartApp, restartUnavailable,
                hostLabel, version, srcDir, voiceCapable, getWebInfo, getWirescopeInfo, getAttachInfo, sendInput, resizePty, onControlChange,
                query, createSession, killSession, restartSession, getCatalogs, nodeLogFile,
                seatImport, importCreate, setClientToken,
                listPeers, getPeer, listTeams, getTeam, listTickets, opClients, teamIdentity, teamOfSeat, seatTeams, attentionOf, opRecords, opTeamReads, opOps, resolveLead, deliverOperatorAct, permissionHolds, permissionHoldTeams, answerPermission,
                listSandboxes, getSandbox, listAgents, getAgent, listWorktrees,
                listDocs, getDoc, getDocSection, searchDocs,
                getSessionArgs, setSessionArgs, describeSession,
                getSkillCatalog, setSessionSkills,
                listSleepers, getSleeper, sleepSession, wakeSession, exportMemory,
                getProfile, setProfile, deleteProfile,
                deliverDm, claimDms, listDmOrigins, receiveRoster, offerFor, receiveOffers, listOffers, listTestjobs, readTestjobOutput, setTestjobSlots, setTestjobExclusive, setTestjobBoxArgs, noteDialer,
                notifications, openRequests, replyNote,
                wtermOpen, wtermInput, wtermResize, wtermClose, onWtermStreams,
                getAssistant,
                opEvents, opEventsPingMs,
                startedAt, packaged,
                suiteRunner, suiteRunnerError, suiteDesk, suiteToken, token, insecure, clodexHome }) {
    this._port = port;
    this._phoneSessionsFile = clodexHome ? path.join(clodexHome, PHONE_SESSIONS_FILE) : null;
    this._phoneSessions = null;
    this._host = host || '127.0.0.1';
    this._basePath = resolveRemoteBasePath(basePath, warn);
    this._warn = typeof warn === 'function' ? warn : null;
    this._pagePath = pagePath;
    this._getSessions = getSessions;
    this._getSession = getSession || ((name) => (this._getSessions() || []).find(s => s && s.name === name) || null);
    this._listWorkspaces = listWorkspaces || null;
    this._getTranscript = getTranscript;
    this._send = send;
    this._restartApp = restartApp || null;
    this._restartUnavailable = typeof restartUnavailable === 'function' ? restartUnavailable : null;
    this._hostLabel = hostLabel || 'clodex';
    this._version = version || '';
    this._srcDir = srcDir || null;
    this._voiceCapable = voiceCapable === true;
    // The browser frontend's host, read per hello (t30). A getter, not a value:
    // web-host.js starts after this server is constructed, and is absent
    // entirely under Electron.
    this._getWebInfo = typeof getWebInfo === 'function' ? getWebInfo : null;
    // This box's wirescope, read per hello (t443). A getter for the same reason:
    // the port is a live settings value and the supervisor's gate can change
    // under a running server.
    this._getWirescopeInfo = typeof getWirescopeInfo === 'function' ? getWirescopeInfo : null;
    this._getAttachInfo = getAttachInfo || null;
    this._sendInput = sendInput || null;
    this._resizePty = resizePty || null;
    this._onControlChange = onControlChange || null;
    this._query = query || null;
    this._createSession = createSession || null;
    this._killSession = killSession || null;
    this._restartSession = restartSession || null;
    this._getCatalogs = getCatalogs || null;
    this._nodeLogFile = typeof nodeLogFile === 'function' ? nodeLogFile : null;
    this._seatImport = seatImport || null;
    this._importCreate = importCreate || null;
    this._importCommits = new Map();
    this._setClientToken = setClientToken || null;
    this._listPeers = listPeers || null;
    this._getPeer = getPeer || null;
    this._listTeams = listTeams || null;
    this._getTeam = getTeam || null;
    this._listTickets = listTickets || null;
    this._opClients = opClients || null;
    this._teamIdentity = typeof teamIdentity === 'function' ? teamIdentity : null;
    this._teamOfSeat = typeof teamOfSeat === 'function' ? teamOfSeat : null;
    this._seatTeams = typeof seatTeams === 'function' ? seatTeams : null;
    this._attentionKind = typeof attentionOf === 'function' ? attentionOf : null;
    this._opRecords = opRecords || null;
    this._opTeamReads = opTeamReads || null;
    this._startedAt = Number.isFinite(startedAt) ? startedAt : null;
    this._packaged = packaged === true;
    this._opEvents = opEvents || null;
    this._opEventsPingMs = opEventsPingMs || SSE_HEARTBEAT_MS;
    this._opStreams = new Set();
    this._opOps = opOps || null;
    this._resolveLead = typeof resolveLead === 'function' ? resolveLead : null;
    this._deliverOperatorAct = typeof deliverOperatorAct === 'function' ? deliverOperatorAct : null;
    this._permissionHolds = typeof permissionHolds === 'function' ? permissionHolds : null;
    this._permissionHoldTeams = typeof permissionHoldTeams === 'function' ? permissionHoldTeams : null;
    this._answerPermission = typeof answerPermission === 'function' ? answerPermission : null;
    this._opInflight = new Map();
    this._listSandboxes = listSandboxes || null;
    this._getSandbox = getSandbox || null;
    this._listAgents = listAgents || null;
    this._getAgent = getAgent || null;
    this._listWorktrees = listWorktrees || null;
    this._listDocs = listDocs || null;
    this._getDoc = getDoc || null;
    this._getDocSection = getDocSection || null;
    this._searchDocs = searchDocs || null;
    this._getSessionArgs = getSessionArgs || null;
    this._setSessionArgs = setSessionArgs || null;
    this._describeSession = describeSession || null;
    this._getSkillCatalog = getSkillCatalog || null;
    this._setSessionSkills = setSessionSkills || null;
    this._listSleepers = listSleepers || null;
    this._getSleeper = getSleeper || null;
    this._sleepSession = sleepSession || null;
    this._wakeSession = wakeSession || null;
    this._exportMemory = exportMemory || null;
    this._getProfile = getProfile || null;
    this._setProfile = setProfile || null;
    this._deleteProfile = deleteProfile || null;
    this._deliverDm = deliverDm || null;
    this._claimDms = claimDms || null;
    this._listDmOrigins = listDmOrigins || null;
    this._receiveRoster = receiveRoster || null;
    this._offerFor = offerFor || null;
    this._receiveOffers = receiveOffers || null;
    this._listOffers = listOffers || null;
    this._listTestjobs = listTestjobs || null;
    this._readTestjobOutput = readTestjobOutput || null;
    this._setTestjobSlots = setTestjobSlots || null;
    this._setTestjobExclusive = setTestjobExclusive || null;
    this._setTestjobBoxArgs = setTestjobBoxArgs || null;
    this._noteDialer = noteDialer || null;
    this._notifications = notifications || null;
    this._openRequests = openRequests || null;
    this._replyNote = replyNote || null;
    this._getAssistant = typeof getAssistant === 'function' ? getAssistant : null;
    // The peer terminal (t219). Four callbacks that are passed together or not
    // at all: remote-wiring supplies them only while some peer holds the grant,
    // and their ABSENCE is the capability gate — the endpoints 501 and `shell`
    // drops out of hello. A runtime flag check here would be weaker, because it
    // can be true while the operator believes it is false.
    this._wtermOpen = wtermOpen || null;
    this._wtermInput = wtermInput || null;
    this._wtermResize = wtermResize || null;
    this._wtermClose = wtermClose || null;
    this._wterm = new Map();         // seat -> Set of SSE responses (peer terminal feeds)
    // Fired whenever that Map's membership changes, with the seats currently
    // being watched. NOT part of the grant bundle above and deliberately not
    // gated with it: the indicator has to survive the moment the grant is
    // revoked, which is exactly when the last stream goes away and the operator
    // needs to see it go. Absence is an ordinary host with no UI to tell.
    this._onWtermStreams = onWtermStreams || null;
    this._server = null;
    this._starting = null;
    this._stopRequested = false;
    this._clients = new Set();       // live SSE responses (events feed)
    this._attach = new Map();        // name -> Set of SSE responses (attach feeds)
    this._control = new Map();       // name -> { token, client } single holder
    this._activity = new Map();      // name -> 'thinking' | 'idle'
    this._heartbeat = null;
    this._resizePending = new Map(); // name -> { cols, rows, timer }
    this._resizeLast = new Map();    // name -> 'colsxrows' last flushed
    this._gate = makeTokenGate(token);
    this._phoneMac = this._gate.configured ? (id) => sessionMac(token, id) : null;
    this._phoneWarn = typeof warn === 'function' ? warn : () => {};
    this._suiteGate = makeTokenGate(suiteToken);
    this._suiteRunner = suiteRunner || null;
    this._suiteRunnerError = typeof suiteRunnerError === 'function' ? suiteRunnerError : () => null;
    this._suiteDesk = suiteDesk || null;
    this._insecure = !!insecure;
    this._loopback = isLoopbackHost(this._host);
  }

  // Apply (or withdraw) the peer-terminal grant on a RUNNING server. The
  // constructor's copy of these callbacks is only the state at startup; the
  // operator toggles the grant while the box is serving, and a capability with
  // no live off switch is not a capability.
  //
  // ORDER IS THE WHOLE POINT: open streams are closed BEFORE the callbacks are
  // dropped. Reversed, there is a window in which the handler is gone but a
  // live shell stream is still writing to a remote party — revoked on paper,
  // serving in fact. The close carries `revoked` so the consumer reads a
  // decision rather than a dropped tunnel and stops retrying.
  //
  // Withdrawal is keyed on the CALLBACK, never on the bundle: remote-wiring's
  // no-grant return is a truthy object of four nulls, so `!cbs` would read a
  // revocation as an ordinary reconcile and null the handlers with the streams
  // still open. Only the ternary at its call site stands between the two, and a
  // correctness property one cleanup away from false is not a property.
  setWtermCallbacks(cbs) {
    const next = (cbs && cbs.wtermOpen) ? cbs : null;
    const had = !!this._wtermOpen;
    if (had && !next) this.dropAllWterm('revoked');
    this._wtermOpen = (next && next.wtermOpen) || null;
    this._wtermInput = (next && next.wtermInput) || null;
    this._wtermResize = (next && next.wtermResize) || null;
    this._wtermClose = (next && next.wtermClose) || null;
  }

  get running() { return !!this._server; }
  get port() { return this._port; }
  get basePath() { return this._basePath; }
  get refusing() { return !this._gate.configured && !this._suiteGate.configured && !this._loopback && !this._insecure; }

  start() {
    if (this._server) return Promise.resolve();
    if (this._starting) {
      this._stopRequested = false;
      return this._starting;
    }
    this._stopRequested = false;
    const starting = new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        try { this._route(req, res); }
        catch (e) { this._json(res, 500, { ok: false, error: e.message }); }
      });
      server.on('error', (err) => {
        if (this._server === server) return;
        if (this._starting === starting) this._starting = null;
        reject(err);
      });
      server.listen(this._port, this._host, () => {
        if (this._starting === starting) this._starting = null;
        if (this._stopRequested) {
          this._stopRequested = false;
          server.close();
          resolve();
          return;
        }
        this._server = server;
        this._port = server.address().port;
        this._heartbeat = setInterval(() => {
          for (const res of this._clients) {
            try { res.write(': ping\n\n'); } catch {}
          }
          for (const set of this._attach.values()) {
            for (const res of set) {
              try { res.write(': ping\n\n'); } catch {}
            }
          }
          // Peer terminals heartbeat too. An idle shell is the NORMAL state of
          // this stream — an operator opens a terminal and reads it — so
          // without a ping a tunnel or proxy reaps the connection precisely
          // when nothing is wrong.
          for (const set of this._wterm.values()) {
            for (const res of set) {
              try { res.write(': ping\n\n'); } catch {}
            }
          }
          // Re-report on the same tick. The membership events are the fast
          // path, but they only reach the windows that existed when they
          // fired — a workspace window opened while a peer is already in a
          // shell would otherwise show nothing until that shell closed. An
          // indicator whose accuracy depends on when you opened your window is
          // not one an operator can rely on.
          //
          // Convergence runs BOTH ways, because `_notifyWtermStreams` rebuilds
          // the whole seat list from `_wterm` rather than sending a delta: a
          // mark the receiver holds for a seat no longer in the set is cleared
          // by the same message that sets the others (peers-ui's handler
          // deletes any `data-served-terminal` outside `live`). So a dropped
          // event self-heals within a heartbeat in either direction, and no
          // caller has to pair its add with a matching remove.
          this._notifyWtermStreams();
        }, SSE_HEARTBEAT_MS);
        resolve();
      });
    });
    this._starting = starting;
    return starting;
  }

  stop() {
    if (!this._server) {
      if (this._starting) this._stopRequested = true;
      return;
    }
    clearInterval(this._heartbeat);
    this._heartbeat = null;
    for (const res of this._clients) { try { res.end(); } catch {} }
    this._clients.clear();
    for (const close of [...this._opStreams]) close();
    for (const name of [...this._control.keys()]) this._setControl(name, null);
    for (const set of this._attach.values()) {
      for (const res of set) { try { res.end(); } catch {} }
    }
    this._attach.clear();
    // Reason-carrying, not a bare end: a stopping server is a decision too.
    this.dropAllWterm('offline');
    this._control.clear();
    for (const p of this._resizePending.values()) clearTimeout(p.timer);
    this._resizePending.clear();
    this._resizeLast.clear();
    try { this._server.close(); } catch {}
    this._server = null;
  }

  notifyActivity(name, state, turnEnd, ts) {
    this._activity.set(name, state);
    this._broadcast('activity', { name, state, turnEnd: !!turnEnd, ts: typeof ts === 'number' ? ts : null });
  }

  notifyTurn(name, turn) {
    this._broadcast('turn', { name, ...turn });
  }

  notifyProposal(name, p) {
    this._broadcast('proposal', { name, ...p });
  }

  notifyProgress(name) {
    this._broadcast('progress', { name });
  }

  notifyInbox(payload) {
    this._broadcast('inbox', payload);
  }

  notifyAttention(name, workspaceId, attn) {
    this._broadcast('attention', {
      name,
      workspaceId: workspaceId == null ? null : workspaceId,
      kind: attn && attn.kind ? attn.kind : null,
      ts: attn && typeof attn.ts === 'number' ? attn.ts : null,
    });
  }

  notifySessions() {
    const live = new Set((this._getSessions() || []).map(s => s.name));
    for (const name of this._activity.keys()) {
      if (!live.has(name)) this._activity.delete(name);
    }
    for (const name of this._attach.keys()) {
      if (!live.has(name)) this._dropAttach(name);
    }
    // A peer-terminal stream outlives its seat otherwise, and the seat is what
    // every local surface hangs on: the mark is a sidebar row attribute, and a
    // killed or archived session has no row. The peer keeps typing into a live
    // login shell with nothing on this box able to say so.
    //
    // Worse on recovery. The drawer shell is NOT reaped by a kill (only by a
    // window close and by session:forget), so recreating the same name in the
    // same workspace hands a surviving stream input rights against the same
    // still-running shell — with no fresh `wtermOpen`, so the
    // `peer-terminal-open` chip never fires again for a party that is back
    // inside it.
    //
    // The SHELL is deliberately left running: it is the operator's own, and a
    // restart-through-kill has to keep whatever is in it. Only the peer's view
    // of it ends here. Keys are spread because `_closeWterm` deletes from the
    // Map this iterates.
    for (const seat of [...this._wterm.keys()]) {
      if (!live.has(seat)) this.dropWterm(seat, 'closed');
    }
    this._broadcast('sessions', {});
  }

  notifyDmMail(origin) {
    this._broadcast('dm-mail', { origin });
  }

  notifySuiteMail(origin) {
    this._broadcast('suite-mail', { origin });
  }

  notifyFiled(name) {
    this._broadcast('filed', { name });
  }

  notifyAssistant(rev) {
    if (!this._phoneAssistant() || !Number.isSafeInteger(rev)) return;
    this._broadcast('assistant', { rev });
  }

  _phoneAssistant() {
    if (!this._getAssistant) return null;
    let svc = null;
    try { svc = this._getAssistant(); } catch { return null; }
    try { return svc && typeof svc.phoneOn === 'function' && svc.phoneOn() === true ? svc : null; } catch { return null; }
  }

  _handleAssistant(req, res, p, url) {
    const svc = this._phoneAssistant();
    if (!svc) return this._json(res, 404, { ok: false, error: 'not found' });
    const refused = (out) => this._json(res, ASSISTANT_STATUS[out.code] || 409, { ok: false, code: out.code, error: out.detail || 'refused' });
    if (req.method === 'GET' && p === '/api/assistant/snapshot') {
      const raw = url.searchParams.get('after');
      if (raw !== null && !/^\d{1,15}$/.test(raw)) return this._json(res, 400, { ok: false, error: 'bad after (expected a revision)' });
      const out = svc.phoneSnapshot({ after: raw === null ? null : Number(raw), deliver: true });
      if (!out || out.ok === false) return refused(out || { code: 'error' });
      return this._json(res, 200, { ok: true, ...out });
    }
    if (req.method === 'POST' && p === '/api/assistant/message') {
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        let out;
        try { out = svc.submit({ requestId: msg.id, text: msg.text, seenRev: msg.seenRev, surface: 'web' }); } catch { out = null; }
        if (!out || out.ok !== true) return refused(out || { code: 'error' });
        return this._json(res, 200, { ok: true, requestId: out.requestId, status: out.status });
      }, ASSISTANT_MAX_BODY);
    }
    if (req.method === 'POST' && p === '/api/assistant/stop') {
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, async (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        let out;
        try { out = await svc.stopRequest({ requestId: msg.id, surface: 'web' }); } catch { out = null; }
        if (!out || out.ok !== true) return refused(out || { code: 'error' });
        return this._json(res, 200, { ok: true, requestId: out.requestId, status: out.status });
      }, ASSISTANT_MAX_BODY);
    }
    return this._json(res, 404, { ok: false, error: 'not found' });
  }

  pushOutput(name, chunk) {
    const set = this._attach.get(name);
    if (!set || set.size === 0) return;
    const b64 = Buffer.isBuffer(chunk) ? chunk.toString('base64') : Buffer.from(chunk).toString('base64');
    const frame = `event: output\ndata: ${JSON.stringify({ b64 })}\n\n`;
    for (const res of set) {
      try {
        res.write(frame);
        if (res.writableLength > ATTACH_MAX_BUFFERED) res.destroy();
      } catch {}
    }
  }

  // Peer-terminal output. Same shape and the same 4MB rule as pushOutput, and
  // the rule is not optional here either: a half-open tunnel that keeps
  // buffering renders a stale terminal as a live one, which on a SHELL means an
  // operator reading output that no longer describes the box.
  pushWtermOutput(seat, chunk) {
    const set = this._wterm.get(seat);
    if (!set || set.size === 0) return;
    const b64 = Buffer.isBuffer(chunk) ? chunk.toString('base64') : Buffer.from(chunk).toString('base64');
    const frame = `event: output\ndata: ${JSON.stringify({ b64 })}\n\n`;
    for (const res of set) {
      try {
        res.write(frame);
        if (res.writableLength > ATTACH_MAX_BUFFERED) res.destroy();
      } catch {}
    }
  }

  pushWtermExit(seat, exitCode) {
    this._closeWterm(seat, { event: 'exit', data: { exitCode } });
  }

  // Ending a peer-terminal stream ALWAYS says why. An end with no reason is
  // indistinguishable from a dropped tunnel, so the consumer would sit in its
  // reconnect backoff retrying against a decision — which is exactly what
  // revocation is. `reason` is a code from peer-shell's vocabulary.
  dropWterm(seat, reason) {
    this._closeWterm(seat, { event: 'closed', data: { reason: reason || 'closed' } });
  }

  // Every open peer-terminal stream, closed with one reason. Used by revocation
  // and by stop(): a grant that goes away must not leave a live shell stream
  // behind it.
  dropAllWterm(reason) {
    for (const seat of [...this._wterm.keys()]) this.dropWterm(seat, reason);
  }

  _closeWterm(seat, { event, data }) {
    const set = this._wterm.get(seat);
    this._wterm.delete(seat);
    if (!set) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of set) { try { res.write(frame); res.end(); } catch {} }
    this._notifyWtermStreams();
  }

  // Which seats a remote party is WATCHING right now. Reported from the one
  // place that knows — the Map — rather than inferred from opens and closes at
  // the call sites, because the ways a stream ends are not all call sites: a
  // socket dropped by the tunnel and a res.destroy() from the 4MB backpressure
  // rule both arrive as `req.on('close')` and neither passes through an
  // explicit close. An indicator built from counted opens would leak one every
  // time either happens, and an indicator that over-reports a live shell is
  // worse than none — it teaches the operator to ignore it.
  //
  // Errors are swallowed: this is a UI signal, and a renderer fault must not
  // take down a request path on the wire.
  _notifyWtermStreams() {
    if (!this._onWtermStreams) return;
    const seats = [];
    for (const [seat, set] of this._wterm) if (set.size > 0) seats.push(seat);
    try { this._onWtermStreams(seats); } catch {}
  }

  // Is anyone watching this seat? The same question `_notifyWtermStreams`
  // answers for the UI, asked by the input routes so that what the operator is
  // shown and what a peer is allowed to do cannot drift apart: one Map, one
  // membership test, and `_notifyWtermStreams` filters on `size` too — a seat
  // this refuses must not be a seat the sidebar marks. No path leaves an empty
  // set in the Map today (the drop handler deletes the key as it empties), so
  // the size test is belt-and-braces; a path that ever did would otherwise
  // grant input to a seat with no watcher.
  _wtermAttached(seat) {
    const set = this._wterm.get(seat);
    return !!(set && set.size > 0);
  }

  pushTelemetry(name, tele) {
    const set = this._attach.get(name);
    if (!set || set.size === 0) return;
    const frame = `event: telemetry\ndata: ${JSON.stringify(tele)}\n\n`;
    for (const res of set) {
      try { res.write(frame); } catch {}
    }
  }

  // Carries a small trigger {kind, args}, never rendered content: the viewer maps
  // kind to its own render and pulls content back through the query RPC.
  pushUiEvent(name, kind, args) {
    if (!kind || typeof kind !== 'string') return;
    const set = this._attach.get(name);
    if (!set || set.size === 0) return;
    const frame = `event: ui\ndata: ${JSON.stringify({ kind, args: args || {} })}\n\n`;
    for (const res of set) { try { res.write(frame); } catch {} }
  }

  // Owner geometry is canonical. No feedback loop only because viewers push
  // geometry on an explicit fit, never on an applied resize.
  notifyResize(name, cols, rows) {
    if (!(cols > 0 && rows > 0)) return;
    const set = this._attach.get(name);
    if (!set || set.size === 0) return;
    const pending = this._resizePending.get(name);
    if (pending) {
      pending.cols = cols; pending.rows = rows;
      return;                          // timer already scheduled; latest wins
    }
    const entry = { cols, rows, timer: null };
    entry.timer = setTimeout(() => this._flushResize(name), RESIZE_DEBOUNCE_MS);
    this._resizePending.set(name, entry);
  }

  _flushResize(name) {
    const entry = this._resizePending.get(name);
    this._resizePending.delete(name);
    if (!entry) return;
    const set = this._attach.get(name);
    if (!set || set.size === 0) { this._resizeLast.delete(name); return; }
    const key = `${entry.cols}x${entry.rows}`;
    if (this._resizeLast.get(name) === key) return;   // dedup: no real change
    this._resizeLast.set(name, key);
    const frame = `event: resize\ndata: ${JSON.stringify({ cols: entry.cols, rows: entry.rows })}\n\n`;
    for (const res of set) { try { res.write(frame); } catch {} }
  }

  notifyExit(name, exitCode) {
    const set = this._attach.get(name);
    if (set) {
      const frame = `event: exit\ndata: ${JSON.stringify({ exitCode })}\n\n`;
      for (const res of set) { try { res.write(frame); res.end(); } catch {} }
    }
    this._dropAttach(name);
  }

  _dropAttach(name) {
    const set = this._attach.get(name);
    if (set) { for (const res of set) { try { res.end(); } catch {} } }
    this._attach.delete(name);
    const pending = this._resizePending.get(name);
    if (pending) { clearTimeout(pending.timer); this._resizePending.delete(name); }
    this._resizeLast.delete(name);
    this._setControl(name, null);
  }

  _setControl(name, holder) {
    const prev = this._control.get(name) || null;
    if (!prev && !holder) return;
    if (holder) this._control.set(name, holder); else this._control.delete(name);
    const client = holder ? holder.client : null;
    const set = this._attach.get(name);
    if (set) {
      const frame = `event: control\ndata: ${JSON.stringify({ holder: client })}\n\n`;
      for (const res of set) { try { res.write(frame); } catch {} }
    }
    if (this._onControlChange) {
      try { this._onControlChange(name, client); } catch {}
    }
  }

  _controlToken(name) {
    const cur = this._control.get(name);
    return cur ? cur.token : null;
  }

  activityFor(name) { return this._activity.get(name) || 'idle'; }

  _resources() {
    return RESOURCES.filter((r) => {
      const cb = RESOURCE_CALLBACK[r.name];
      return !cb || !!this[cb];
    }).map((r) => {
      const verbGates = VERB_CALLBACK[r.name] || {};
      const verbs = r.verbs.filter((v) => !verbGates[v] || !!this[verbGates[v]]);
      if (!r.subresources) return verbs.length === r.verbs.length ? r : { ...r, verbs };
      const gates = SUBRESOURCE_CALLBACK[r.name] || {};
      const subresources = {};
      for (const [sub, subVerbs] of Object.entries(r.subresources)) {
        const cb = gates[sub];
        if (!cb) { subresources[sub] = subVerbs; continue; }
        if (typeof cb === 'string') { if (this[cb]) subresources[sub] = subVerbs; continue; }
        const kept = subVerbs.filter((v) => !cb[v] || !!this[cb[v]]);
        if (kept.length) subresources[sub] = kept;
      }
      return { ...r, verbs, subresources };
    });
  }

  _broadcast(event, data) {
    if (!this._server || this._clients.size === 0) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this._clients) {
      try { res.write(frame); } catch {}
    }
  }

  _helloOffers(origin) {
    if (!this._offerFor || !this._receiveOffers || !origin || !NAME_RE.test(origin)) return null;
    let own = null;
    try { own = this._offerFor(origin); } catch { return null; }
    return own ? wireOffers(own) : null;
  }

  _webHost() {
    if (!this._getWebInfo) return null;
    let info;
    try { info = this._getWebInfo(); } catch { return null; }
    if (info && info.socket !== undefined) {
      return validSocketPath(info.socket) ? { socket: info.socket, tokenGated: info.tokenGated === true } : null;
    }
    if (!info || !Number.isInteger(info.port) || info.port <= 0 || info.port > 65535) return null;
    return { port: info.port, tokenGated: info.tokenGated === true };
  }

  // This box's wirescope, for a peer that wants to FORWARD to it (t443) — the
  // same validate-or-null shape as _webHost, and null for the same reason: a
  // consumer that cannot learn the port must get no forward, never a guessed
  // 7800.
  _wirescope() {
    if (!this._getWirescopeInfo) return null;
    let info;
    try { info = this._getWirescopeInfo(); } catch { return null; }
    if (!info || !Number.isInteger(info.port) || info.port <= 0 || info.port > 65535) return null;
    return { port: info.port };
  }

  // Operator-auth gate — runs before ANY routing (viewer page, every /api/*, and
  // the SSE stream: transcripts are sensitive, read-only is not harmless).
  // Returns true to proceed; on refusal it has already written the response.
  _authGate(req, res) {
    // Fail-closed: a non-loopback bind with no configured token is the exact
    // breach condition (container 0.0.0.0 + no secret). Refuse with a hard,
    // observable 503 naming the env var, rather than silently localhost-trusting.
    const provided = this._gate.fromReq(req);
    const suiteOnly = !this._gate.configured && !this._loopback && !this._insecure;
    if (suiteOnly && !(this._suiteGate.configured && this._suiteGate.check(provided))) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Refusing to serve: bound to a non-loopback address with no CLODEX_REMOTE_TOKEN set. Set CLODEX_REMOTE_TOKEN, or CLODEX_REMOTE_INSECURE=1 to override.');
      return false;
    }
    const failed = this._gate.configured || suiteOnly ? originMismatch(req) : originRefusal(req, { ipHost: this._insecure });
    if (failed) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(`forbidden: ${failed} header does not match this host`);
      return false;
    }
    if (suiteOnly) {
      req.suiteScoped = true;
      return true;
    }
    if (this._opClients) {
      const bearer = bearerOf(req);
      const client = isClientToken(bearer) ? this._opClients.identify(bearer) : null;
      if (client) {
        req.opClient = { id: client.id };
        return true;
      }
      if ((isClientToken(bearer) || isClientToken(provided)) && !(this._gate.configured && this._gate.check(provided))) {
        return this._unauthorized(res);
      }
    }
    if (!this._gate.check(provided)) {
      if (this._suiteGate.configured && this._suiteGate.check(provided)) {
        req.suiteScoped = true;
        return true;
      }
      if (provided == null && this._phoneSessionSignedIn(req)) {
        req.opPeer = false;
        return true;
      }
      return this._unauthorized(res);
    }
    // Bookmark path: a valid ?token= seeds an HttpOnly cookie so the viewer's
    // later XHR + EventSource authenticate without page JS ever touching the
    // token (EventSource can't set headers — the cookie is the mechanism).
    if (this._gate.configured) this._maybeSetSessionCookie(req, res);
    req.opPeer = peerForm(req, provided);
    return true;
  }

  _unauthorized(res) {
    res.writeHead(401, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'WWW-Authenticate': 'Bearer',
    });
    res.end('unauthorized');
    return false;
  }

  _maybeSetSessionCookie(req, res) {
    let q = null;
    try { q = new URL(req.url, 'http://localhost').searchParams.get('token'); } catch { /* keep null */ }
    if (!q) return;
    const proto = String((req.headers && req.headers['x-forwarded-proto']) || '');
    const secure = /https/i.test(proto) ? '; Secure' : '';
    const cookies = [];
    if (!this._phoneSessionSignedIn(req)) {
      const id = crypto.randomBytes(32).toString('hex');
      this._phoneSessionAdd(this._phoneMac(id));
      cookies.push(`${PHONE_SESSION_COOKIE}${this._port}=${id}; HttpOnly; SameSite=Strict; Path=/${secure}`);
    }
    if (/(?:^|;\s*)clodex_remote_token=/.test((req.headers && req.headers['cookie']) || '')) {
      cookies.push(`clodex_remote_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict${secure}`);
    }
    if (cookies.length) res.setHeader('Set-Cookie', cookies);
  }

  _phoneSessionSignedIn(req) {
    const id = phoneSessionCookieOf(req, this._port);
    if (!id) return false;
    return hashListHas(this._phoneSessionList(), this._phoneMac(id));
  }

  _phoneSessionList() {
    const file = this._phoneSessionsFile;
    if (!file) return this._phoneSessions || (this._phoneSessions = []);
    let stat = null;
    try { stat = fs.statSync(file); } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') return this._phoneSessionsUnreadable(e);
    }
    const stamp = stat ? `${stat.mtimeMs}:${stat.size}` : 'absent';
    if (this._phoneSessions && this._phoneSessions.stamp === stamp) return this._phoneSessions.list;
    let list = [];
    if (stat) {
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
        if (e.code !== 'ENOENT') return this._phoneSessionsUnreadable(e);
      }
      let rec = null;
      try { rec = JSON.parse(text); } catch { rec = null; }
      if (rec && Array.isArray(rec.sessions)) list = rec.sessions.filter((h) => typeof h === 'string');
    }
    this._phoneSessions = { stamp, list };
    return list;
  }

  _phoneSessionsUnreadable(e) {
    this._phoneSessionsFile = null;
    this._phoneSessions = (this._phoneSessions && this._phoneSessions.list) || [];
    this._phoneWarn(`phone sessions: cannot read ${PHONE_SESSIONS_FILE} (${(e && e.code) || 'no error code'}); sessions are kept in memory until restart`);
    return this._phoneSessions;
  }

  _phoneSessionAdd(mac) {
    const list = this._phoneSessionList().concat(mac).slice(-PHONE_SESSIONS_MAX);
    const file = this._phoneSessionsFile;
    if (!file) { this._phoneSessions = list; return; }
    try {
      atomicWriteFileSync(file, JSON.stringify({ sessions: list }));
      this._phoneSessions = null;
    } catch (e) {
      this._phoneSessionsFile = null;
      this._phoneSessions = list;
      this._phoneWarn(`phone sessions: cannot write ${file} (${(e && e.code) || e}); sessions are kept in memory until restart`);
    }
  }

  _liveSessions() {
    return (this._getSessions() || []).map(s => ({ ...s, activity: this.activityFor(s.name) }));
  }

  _ticketRows(team) {
    const tickets = this._listTickets() || [];
    return team != null ? tickets.filter((t) => t && t.team === team) : tickets;
  }

  _ticketHits(id, team) {
    const hits = (this._listTickets() || []).filter((t) => t && t.id === id);
    return team != null ? hits.filter((t) => t.team === team) : hits;
  }

  _seatTeam(name) {
    try { return this._teamOfSeat(name) || null; } catch { return null; }
  }

  _attentionOf(name) {
    if (!this._attentionKind) return null;
    let kind = null;
    try { kind = this._attentionKind(name); } catch { kind = null; }
    return typeof kind === 'string' && kind ? kind : null;
  }

  _seatTeamLookup() {
    let of = null;
    if (this._seatTeams) { try { of = this._seatTeams(); } catch { of = null; } }
    if (typeof of !== 'function') return (name) => this._seatTeam(name);
    return (name) => { try { return of(name) || null; } catch { return null; } };
  }

  _opNotes(items, client) {
    const notes = Array.isArray(items) ? items : [];
    if (!client) return notes;
    const seen = (t) => typeof t === 'string' && !!t && this._opClients.allows(client.id, t, 'seats');
    const actor = (by) => (by && by.kind === 'seat' && !seen(by.team) ? { kind: 'seat', ...(by.onBehalf === true ? { onBehalf: true } : {}) } : by);
    return notes.map((n) => {
      if (!n || typeof n !== 'object' || (n.raisedBy == null && n.closedBy == null && !Array.isArray(n.history))) return n;
      const out = { ...n };
      if (n.raisedBy && typeof n.raisedBy === 'object') out.raisedBy = seen(n.raisedBy.team) ? { seat: n.raisedBy.seat, team: n.raisedBy.team } : { seat: n.raisedBy.seat };
      if (n.closedBy) out.closedBy = actor(n.closedBy);
      if (Array.isArray(n.history)) out.history = n.history.map((e) => (e && e.by ? { ...e, by: actor(e.by) } : e));
      return out;
    });
  }

  _waitingInbox(url, client) {
    let svc = null;
    try { svc = this._getAssistant ? this._getAssistant() : null; } catch { svc = null; }
    if (!svc || typeof svc.waitingInbox !== 'function') return null;
    const team = url.searchParams.get('team');
    if (team !== null && !NAME_RE.test(team)) return null;
    const rawListed = parseInt(url.searchParams.get('listed'), 10);
    const limit = Number.isFinite(rawListed) ? Math.max(1, Math.min(200, rawListed)) : 20;
    const rawFrom = parseInt(url.searchParams.get('questionsFrom'), 10);
    const questionsFrom = Number.isFinite(rawFrom) ? Math.max(0, rawFrom) : 0;
    const clients = this._opClients;
    const may = client ? {
      tickets: (t) => clients.allows(client.id, t, 'board') || clients.allows(client.id, t, 'ticket'),
      records: (scope) => clients.allowsRecords(client.id, scope),
      seats: (t) => clients.allows(client.id, t, 'seats'),
    } : null;
    return Promise.resolve().then(() => svc.waitingInbox({ team: team === null ? undefined : team, limit, may, questionsFrom })).then((out) => (out && Array.isArray(out.notes) && out.tally ? out : null), () => null);
  }

  _handleOpV1Node(req, res, client, segs, url) {
    if (segs[0] === 'inbox' && segs.length === 1) {
      if (client && !this._opClients.allowsInbox(client.id)) return this._json(res, 403, { ok: false, error: 'not granted', verb: 'inbox' });
      if (!this._notifications) return this._json(res, 501, { ok: false, error: 'inbox not available' });
      const rawLimit = parseInt(url.searchParams.get('limit'), 10);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, rawLimit)) : 50;
      const rawBefore = parseInt(url.searchParams.get('before'), 10);
      const before = Number.isFinite(rawBefore) ? rawBefore : null;
      const page = this._notifications.page({ limit, before });
      const body = { ok: true, notes: this._opNotes(page.items, client), unread: this._notifications.unreadCount() };
      const grouped = url.searchParams.get('waiting') === '1' ? this._waitingInbox(url, client) : null;
      if (!grouped) return this._json(res, 200, body);
      return grouped.then((waiting) => this._json(res, 200, waiting ? { ...body, waiting } : body));
    }
    if (segs[0] !== 'records' || segs.length < 2 || segs.length > 3) return this._json(res, 404, { ok: false, error: 'not found' });
    const scope = segs[1];
    if (!NAME_RE.test(scope)) return this._json(res, 400, { ok: false, error: 'bad record scope' });
    if (client && !this._opClients.allowsRecords(client.id, scope)) return this._json(res, 403, { ok: false, error: 'not granted', scope, verb: 'records' });
    if (!this._opRecords) return this._json(res, 501, { ok: false, error: 'records not available' });
    if (segs.length === 3) {
      const rec = this._opRecords.get(scope, segs[2]);
      if (!rec) return this._json(res, 404, { ok: false, error: 'Record not found' });
      return this._json(res, 200, { ok: true, scope, record: rec });
    }
    const match = url.searchParams.get('match');
    if (match !== null && match !== 'most') return this._json(res, 400, { ok: false, error: 'bad match', match });
    const rawLimit = parseInt(url.searchParams.get('limit'), 10);
    const out = this._opRecords.list(scope, { q: url.searchParams.get('q'), limit: Number.isFinite(rawLimit) ? rawLimit : undefined, ...(match ? { match } : {}) });
    if (!out) return this._json(res, 404, { ok: false, error: 'Scope not found' });
    return this._json(res, 200, { ok: true, scope, ...(match ? { match } : {}), total: out.total, records: out.records });
  }

  _handleOpV1SeatFiles(res, team, seat, url) {
    if (!this._query) return this._json(res, 501, { ok: false, error: 'query not available' });
    if (!NAME_RE.test(seat) || this._seatTeam(seat) !== team) return this._json(res, 404, { ok: false, error: 'Seat not found' });
    const at = url.searchParams.get('path');
    return Promise.resolve()
      .then(() => (at ? this._query(seat, 'filePeek', { path: at }) : this._query(seat, 'files', {})))
      .then((out) => this._json(res, out && out.ok ? 200 : queryErrorStatus(out), out || { ok: false, error: 'query failed' }))
      .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
  }

  _handleOpEvents(req, res, client, url) {
    const events = this._opEvents;
    if (!events) return this._json(res, 501, { ok: false, error: 'events not available' });
    const after = url.searchParams.get('after');
    if (after != null && !events.parseCursor(after)) return this._json(res, 400, { ok: false, error: 'bad after cursor' });
    const ops = this._opClients;
    const id = client ? client.id : null;
    const live = () => id == null || !!ops.get(id);
    let closed = false;
    let offEvents = null;
    let offClients = null;
    let timer = null;
    const close = () => {
      if (closed) return;
      closed = true;
      if (offEvents) offEvents();
      if (offClients) offClients();
      clearInterval(timer);
      this._opStreams.delete(close);
      try { res.end(); } catch {}
    };
    const frame = (name, data, cursor) => {
      if (closed) return;
      try { res.write(`${cursor ? `id: ${cursor}\n` : ''}event: ${name}\ndata: ${JSON.stringify(data)}\n\n`); } catch {}
    };
    const send = (ev) => {
      if (closed) return;
      if (!live()) return close();
      if (id != null && !ops.allows(id, ev.team, 'events')) return;
      const { seq, ...out } = ev;
      frame(ev.kind, out, ev.cursor);
    };
    const ping = () => {
      if (!live()) return close();
      frame('ping', { cursor: events.cursor() });
    };
    this._sseRaw(req, res);
    this._opStreams.add(close);
    req.on('close', close);
    const backlog = events.since(after);
    if (backlog.gap) frame('gap', { cursor: events.cursor() });
    for (const ev of backlog.events) send(ev);
    ping();
    if (closed) return;
    offEvents = events.on(send);
    if (id != null && typeof ops.on === 'function') offClients = ops.on(() => { if (!live()) close(); });
    timer = setInterval(ping, this._opEventsPingMs);
  }

  _peerGrants() {
    let rows = [];
    try { rows = this._listTeams ? this._listTeams() || [] : []; } catch { rows = []; }
    const verbs = [...OP_READ_VERBS, ...OP_ACT_VERBS];
    return rows.filter((t) => t && typeof t.name === 'string' && NAME_RE.test(t.name)).map((t) => {
      let teamId = null;
      try { teamId = this._teamIdentity ? this._teamIdentity(t.name) || null : null; } catch { teamId = null; }
      return { team: t.name, verbs: [...verbs], teamId, gone: false };
    });
  }

  _handleOpV1(req, res, p, url) {
    if (req.method !== 'GET') return this._json(res, 405, { ok: false, error: 'method not allowed' });
    const segs = p.slice(OP_V1_PREFIX.length).split('/').map(decodeSeg);
    if (segs.some((s) => s == null)) return this._json(res, 400, { ok: false, error: 'bad path' });
    const client = req.opClient ? this._opClients.get(req.opClient.id) : null;
    if (req.opClient && !client) return this._unauthorized(res);
    if (segs.length === 1 && segs[0] === 'events') return this._handleOpEvents(req, res, client, url);
    if (segs.length === 1 && segs[0] === 'hello' && !client && req.opPeer === true) {
      return this._json(res, 200, {
        ok: true, protocol: 1, node: this._hostLabel, bootId: BOOT_ID, version: this._version,
        startedAt: this._startedAt, packaged: this._packaged,
        client: { id: 'peer', label: 'peer link' }, unscoped: true,
        grants: this._peerGrants(),
        records: this._opRecords && typeof this._opRecords.scopes === 'function' ? this._opRecords.scopes() : [],
        inbox: true,
      });
    }
    if (segs.length === 1 && segs[0] === 'hello') {
      const seen = client && typeof this._opClients.view === 'function' ? this._opClients.view(client.id) || client : client;
      return this._json(res, 200, {
        ok: true, protocol: 1, node: this._hostLabel, bootId: BOOT_ID, version: this._version,
        startedAt: this._startedAt, packaged: this._packaged,
        client: client ? { id: client.id, label: client.label } : null,
        grants: seen ? seen.grants : null,
        records: client ? client.records : null,
        inbox: client ? client.inbox : null,
      });
    }
    if (segs.length === 1 && segs[0] === 'holds') return this._handleOpV1Holds(res, client, url);
    if (segs[0] === 'records' || segs[0] === 'inbox') return this._handleOpV1Node(req, res, client, segs, url);
    if (segs[0] !== 'teams' || segs.length < 2) return this._json(res, 404, { ok: false, error: 'not found' });
    const team = segs[1];
    if (!NAME_RE.test(team)) return this._json(res, 400, { ok: false, error: 'bad team name' });
    const sub = segs.slice(2);
    let verb = null;
    if (sub.length === 0) verb = 'team';
    else if (sub.length === 1 && sub[0] === 'board') verb = 'board';
    else if (sub.length === 2 && sub[0] === 'tickets') verb = 'ticket';
    else if (sub.length === 1 && sub[0] === 'seats') verb = 'seats';
    else if (sub.length === 3 && sub[0] === 'seats' && sub[2] === 'output') verb = 'seat_output';
    else if (sub.length === 3 && sub[0] === 'seats' && sub[2] === 'files') verb = 'seat_files';
    if (sub.length === 1 && (sub[0] === 'activity' || sub[0] === 'cost' || sub[0] === 'releases')) return this._handleOpV1TeamRead(res, client, team, sub[0], url);
    if (!verb) return this._json(res, 404, { ok: false, error: 'not found' });
    if (client && !this._opClients.allows(client.id, team, verb)) {
      return this._json(res, 403, { ok: false, error: 'not granted', team, verb });
    }
    if (verb === 'team') {
      if (!this._getTeam) return this._json(res, 501, { ok: false, error: 'teams not available' });
      const row = this._getTeam(team);
      if (!row) return this._json(res, 404, { ok: false, error: 'Team not found' });
      let teamId = null;
      try { teamId = this._teamIdentity ? this._teamIdentity(team) || null : null; } catch { teamId = null; }
      return this._json(res, 200, { ok: true, team: { ...(client ? opTeamView(row) : row), teamId } });
    }
    if (verb === 'board' || verb === 'ticket') {
      if (!this._listTickets) return this._json(res, 501, { ok: false, error: 'tickets not available' });
      if (verb === 'board') return this._json(res, 200, { ok: true, team, ...boardAnswer(this._ticketRows(team)) });
      if (!TICKET_ID_RE.test(sub[1])) return this._json(res, 400, { ok: false, error: 'bad ticket id' });
      const hits = this._ticketHits(sub[1], team);
      if (!hits.length) return this._json(res, 404, { ok: false, error: 'Ticket not found' });
      return this._json(res, 200, { ok: true, ticket: hits[0] });
    }
    if (!this._teamOfSeat) return this._json(res, 501, { ok: false, error: 'seats not available' });
    if (verb === 'seats') {
      const teamOf = this._seatTeamLookup();
      return this._json(res, 200, { ok: true, team, seats: this._liveSessions().filter((s) => s && teamOf(s.name) === team).map((s) => ({ ...s, attention: this._attentionOf(s.name) })) });
    }
    if (verb === 'seat_files') return this._handleOpV1SeatFiles(res, team, sub[1], url);
    const seat = sub[1];
    if (!NAME_RE.test(seat) || this._seatTeam(seat) !== team) return this._json(res, 404, { ok: false, error: 'Seat not found' });
    return this._handleTranscript(seat, url, res);
  }

  _handleOpV1TeamRead(res, client, team, what, url) {
    if (client && !this._opClients.allows(client.id, team, 'board')) return this._json(res, 403, { ok: false, error: 'not granted', team, verb: 'board' });
    if (!this._opTeamReads || typeof this._opTeamReads[what] !== 'function') return this._json(res, 501, { ok: false, error: `${what} not available` });
    const q = (k) => { const v = url.searchParams.get(k); return v === null ? undefined : v; };
    let r;
    try {
      r = this._opTeamReads[what](what === 'activity'
        ? { team, since: q('since'), until: q('until'), kind: q('kind'), after: q('after') }
        : what === 'releases' ? { team, since: q('since'), until: q('until'), after: q('after') }
          : { team, since: q('since'), until: q('until') });
    } catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
    const answer = (out) => {
      if (!out || !out.ok) {
        const status = out && out.code === 'not found' ? 404 : out && out.code === 'invalid' ? 400 : 500;
        return this._json(res, status, { ok: false, error: (out && out.error) || `${what} failed` });
      }
      return this._json(res, 200, { ok: true, [what]: out.value });
    };
    if (r && typeof r.then === 'function') return r.then(answer, (e) => this._json(res, 500, { ok: false, error: (e && e.message) || `${what} failed` }));
    return answer(r);
  }

  _handleOpV1Holds(res, client, url) {
    const team = url.searchParams.get('team');
    if (typeof team !== 'string' || !NAME_RE.test(team)) return this._json(res, 400, { ok: false, error: 'bad team name' });
    if (client && !this._opClients.allows(client.id, team, 'holds')) return this._json(res, 403, { ok: false, error: 'not granted', team, verb: 'holds' });
    if (!this._permissionHolds) return this._json(res, 501, { ok: false, error: 'holds not available' });
    let rows = [];
    try { rows = this._permissionHolds() || []; } catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
    const teamOf = this._seatTeamLookup();
    const out = [];
    for (const h of rows) {
      const via = h ? this._holdVia(h.seat, team, teamOf) : null;
      if (via) out.push({ ...h, via });
    }
    return this._json(res, 200, { ok: true, team, holds: out });
  }

  _holdVia(seat, team, teamOf = this._seatTeamLookup()) {
    if (!this._permissionHoldTeams) return teamOf(seat) === team ? 'role' : null;
    let list = [];
    try { list = this._permissionHoldTeams(seat, teamOf) || []; } catch { list = []; }
    const hit = Array.isArray(list) ? list.find((x) => x && x.team === team) : null;
    return hit && (hit.via === 'role' || hit.via === 'lead') ? hit.via : null;
  }

  _isOpV1ActRoute(req, p) {
    const segs = p.slice(OP_V1_PREFIX.length).split('/');
    if (segs.length === 3 && segs[0] === 'teams' && segs[2] === 'acts') return true;
    return req.method === 'GET' && segs.length === 2 && segs[0] === 'ops';
  }

  _opReply(entry, inflight) {
    const row = entry.outcome || entry.accepted;
    const out = { ok: true, op: row.op, team: row.team, verb: row.verb, state: row.state, reason: row.reason };
    if (row.ticket) out.ticket = row.ticket;
    if (!entry.outcome && !inflight) out.reason = 'outcome not recorded; it will not be dispatched again';
    return out;
  }

  _handleOpV1Act(req, res, p) {
    const segs = p.slice(OP_V1_PREFIX.length).split('/').map(decodeSeg);
    if (segs.some((s) => s == null)) return this._json(res, 400, { ok: false, error: 'bad path' });
    const client = req.opClient ? this._opClients.get(req.opClient.id) : null;
    if (req.opClient && !client) return this._unauthorized(res);
    if (!this._opOps) return this._json(res, 501, { ok: false, error: 'acts not available' });
    const who = client ? client.id : req.opPeer === true ? 'peer' : 'operator';
    if (segs[0] === 'ops') {
      if (!OP_RE.test(segs[1])) return this._json(res, 400, { ok: false, error: 'bad operation id' });
      let hit;
      try { hit = this._opOps.lookup(who, segs[1]); } catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
      if (!hit) return this._json(res, 404, { ok: false, error: 'Operation not found' });
      return this._json(res, 200, this._opReply(hit, this._opInflight.has(`${who}\n${segs[1]}`)));
    }
    if (req.method !== 'POST') return this._json(res, 405, { ok: false, error: 'method not allowed' });
    const team = segs[1];
    if (!NAME_RE.test(team)) return this._json(res, 400, { ok: false, error: 'bad team name' });
    if (!this._jsonBody(req, res)) return;
    return this._readBody(req, res, (body) => {
      this._opAct(who, client, team, body)
        .then(([code, obj]) => this._json(res, code, obj), (e) => this._json(res, 500, { ok: false, error: e.message }));
    });
  }

  async _opAct(who, client, team, body) {
    const msg = parseJsonObject(body);
    if (!msg) return [400, { ok: false, error: 'bad JSON' }];
    const answering = msg.verb === 'answer_permission';
    const steer = ['seat', 'to', 'lead'].find((k) => Object.prototype.hasOwnProperty.call(msg, k) && !(answering && k === 'seat'));
    if (steer) return [400, { ok: false, error: 'the destination is chosen by the node, not the client', key: steer }];
    const keys = answering ? ['op', 'verb', 'team', 'seat', 'id', 'fingerprint', 'answer'] : ['op', 'verb', 'text', 'ticket'];
    const extra = Object.keys(msg).find((k) => !keys.includes(k));
    if (extra) return [400, { ok: false, error: `unknown key: ${extra}` }];
    const { op, verb } = msg;
    if (typeof op !== 'string' || !OP_RE.test(op)) return [400, { ok: false, error: 'bad operation id' }];
    if (!OP_ACT_VERBS.includes(verb)) return [400, { ok: false, error: 'unknown verb' }];
    let subject;
    let len = 0;
    if (verb === 'message_lead') {
      if (msg.ticket !== undefined) return [400, { ok: false, error: 'message_lead takes no ticket' }];
      if (typeof msg.text !== 'string' || !msg.text.trim()) return [400, { ok: false, error: 'text must be a non-empty string' }];
      len = Buffer.byteLength(msg.text, 'utf8');
      if (len > OP_TEXT_MAX) return [413, { ok: false, error: 'text too large' }];
      subject = msg.text;
    } else if (verb === 'answer_permission') {
      if (msg.team !== team) return [400, { ok: false, error: 'team must name the team in the path' }];
      if (typeof msg.seat !== 'string' || !NAME_RE.test(msg.seat)) return [400, { ok: false, error: 'bad seat name' }];
      if (typeof msg.id !== 'string' || !msg.id || msg.id.length > 256) return [400, { ok: false, error: 'bad request id' }];
      if (typeof msg.fingerprint !== 'string' || !HOLD_FINGERPRINT_RE.test(msg.fingerprint)) return [400, { ok: false, error: 'bad fingerprint' }];
      if (msg.answer !== 'allow' && msg.answer !== 'deny') return [400, { ok: false, error: 'answer must be allow or deny' }];
      subject = `permission:${msg.seat}\n${msg.id}\n${msg.fingerprint}\n${msg.answer}`;
    } else {
      if (msg.text !== undefined) return [400, { ok: false, error: 'request_status takes no text' }];
      if (typeof msg.ticket !== 'string' || !TICKET_ID_RE.test(msg.ticket)) return [400, { ok: false, error: 'bad ticket id' }];
      subject = `ticket:${msg.ticket}`;
    }
    if (client && !this._opClients.allows(client.id, team, verb)) return [403, { ok: false, error: 'not granted', team, verb }];
    const key = `${who}\n${op}`;
    if (this._opInflight.has(key)) await this._opInflight.get(key).catch(() => {});
    const prior = this._opOps.lookup(who, op);
    if (prior) {
      const row = prior.accepted || prior.outcome;
      if (row.team !== team || row.verb !== verb || row.hash !== this._opOps.hashOf(subject)) return [409, { ok: false, error: 'operation id reused' }];
      return [200, this._opReply(prior, this._opInflight.has(key))];
    }
    const run = this._opDispatch(who, client, team, verb, op, subject, len, msg);
    this._opInflight.set(key, run);
    let entry;
    try { entry = await run; } finally { this._opInflight.delete(key); }
    return [200, this._opReply(entry, false)];
  }

  async _opDispatch(who, client, team, verb, op, subject, len, msg) {
    const ticket = verb === 'request_status' ? msg.ticket : null;
    const accepted = this._opOps.accept({ client: who, op, team, verb, subject, len, ticket });
    const done = (state, reason) => ({ accepted, outcome: this._opOps.finish(accepted, state, reason) });
    if (verb === 'answer_permission') return this._opAnswerPermission(client, team, msg, done);
    let seat = null;
    try { seat = this._resolveLead ? await this._resolveLead(team) : null; } catch { seat = null; }
    if (client && !this._opClients.get(client.id)) return done('refused', 'client revoked');
    if (client && !this._opClients.allows(client.id, team, verb)) return done('refused', 'not granted');
    if (typeof seat !== 'string' || !seat) return done('refused', `team ${team} has no lead`);
    let payload = msg.text;
    if (ticket) {
      const t = this._listTickets ? this._ticketHits(ticket, team)[0] : null;
      if (!t) return done('refused', `no ticket ${ticket} on team ${team}`);
      payload = opStatusText(ticket, ticketTitle(t.spec || ''));
    }
    if (!this._deliverOperatorAct) return done('refused', 'delivery not available');
    let out = null;
    try { out = this._deliverOperatorAct(seat, payload); } catch { out = null; }
    if (!out || !out.ok) return done('refused', `the lead did not take it: ${(out && out.code) || 'delivery'}`);
    return done('delivered', null);
  }

  _opAnswerPermission(client, team, msg, done) {
    if (client && !this._opClients.get(client.id)) return done('refused', 'client revoked');
    if (client && !this._opClients.allows(client.id, team, 'answer_permission')) return done('refused', 'not granted');
    if (!this._holdVia(msg.seat, team)) return done('refused', `seat ${msg.seat} is not on team ${team}`);
    if (!this._answerPermission) return done('refused', 'permissions not available');
    let out = null;
    try { out = this._answerPermission(msg.seat, msg.id, msg.fingerprint, msg.answer); } catch { out = null; }
    if (!out || !out.ok) return done('refused', (out && out.error) || 'the seat did not take it');
    return done('delivered', null);
  }

  _sessionView(name) {
    const row = this._getSession(name);
    if (row) return { ...row, activity: this.activityFor(name) };
    const sleeper = this._getSleeper ? this._getSleeper(name) : null;
    return sleeper ? { ...sleeper, activity: 'asleep' } : null;
  }

  _handleSessionGet(name, res) {
    const session = this._sessionView(name);
    if (session) return this._json(res, 200, { ok: true, session });
    return this._json(res, 404, { ok: false, error: 'Session not found' });
  }

  _handleDescribe(name, res) {
    if (!this._describeSession) return this._json(res, 501, { ok: false, error: 'describe not available' });
    const session = this._sessionView(name);
    if (!session) return this._json(res, 404, { ok: false, error: 'Session not found' });
    return Promise.resolve()
      .then(() => this._describeSession(name))
      .then((out) => {
        if (!out || !out.ok) return this._json(res, 404, out || { ok: false, error: 'Session not found' });
        return this._json(res, 200, { ok: true, session, capabilities: out.capabilities, activity: out.activity });
      })
      .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
  }

  _handleTranscript(name, url, res) {
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit'), 10) || 100, 1), 500);
    const sinceRaw = url.searchParams.get('since');
    const since = sinceRaw == null ? null : Math.max(parseInt(sinceRaw, 10) || 0, 0);
    const afterRaw = url.searchParams.get('after');
    let after = null;
    if (afterRaw != null) {
      if (!Number.isFinite(Date.parse(afterRaw))) {
        return this._json(res, 400, { ok: false, error: 'bad after (expected an ISO-8601 instant)' });
      }
      after = afterRaw;
    }
    return Promise.resolve()
      .then(() => this._getTranscript(name, limit, since, after))
      .then((out) => this._json(res, out.ok ? 200 : 404, out))
      .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
  }

  _handleQuery(name, req, res) {
    if (!this._query) return this._json(res, 501, { ok: false, error: 'query not available' });
    if (!this._jsonBody(req, res)) return;
    return this._readBody(req, res, (body) => {
      const msg = parseJsonObject(body);
      if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
      Promise.resolve()
        .then(() => this._query(name, String(msg.kind || ''), msg.args || {}))
        .then((out) => this._json(res, out && out.ok ? 200 : queryErrorStatus(out), out || { ok: false, error: 'query failed' }))
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    });
  }

  // Read side: raw PTY stream with best-effort scrollback replay. The
  // replay reconstructs recent output, NOT exact terminal state — clients
  // must reset their terminal before applying it, and re-replay on
  // reconnect rather than resuming.
  _handleAttach(name, req, res) {
    if (!this._getAttachInfo) return this._json(res, 501, { ok: false, error: 'attach not available' });
    const info = this._getAttachInfo(name);
    if (!info || !info.ok) return this._json(res, 404, { ok: false, error: 'no such session' });
    this._sse(req, res);
    const cur = this._control.get(name);
    const hello = {
      b64: (info.scrollback || Buffer.alloc(0)).toString('base64'),
      cols: info.cols || 80, rows: info.rows || 24,
      holder: cur ? cur.client : null,
    };
    try { res.write(`event: replay\ndata: ${JSON.stringify(hello)}\n\n`); } catch {}
    if (info.telemetry && (info.telemetry.proxy || info.telemetry.ctx)) {
      try { res.write(`event: telemetry\ndata: ${JSON.stringify(info.telemetry)}\n\n`); } catch {}
    }
    let set = this._attach.get(name);
    if (!set) { set = new Set(); this._attach.set(name, set); }
    set.add(res);
    this._clients.delete(res);   // attach feeds are per-session, not the global events feed
    req.on('close', () => {
      set.delete(res);
      if (set.size === 0 && this._attach.get(name) === set) this._dropAttach(name);
    });
  }

  _handleControl(name, req, res) {
    if (!this._sendInput) return this._json(res, 501, { ok: false, error: 'control not available' });
    if (!this._jsonBody(req, res)) return;
    return this._readBody(req, res, (body) => {
      const msg = parseJsonObject(body);
      if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
      const info = this._getAttachInfo ? this._getAttachInfo(name) : null;
      if (!info || !info.ok) return this._json(res, 404, { ok: false, error: 'no such session' });
      if (msg.action === 'acquire') {
        const client = String(msg.client || 'peer').slice(0, 64);
        const token = crypto.randomBytes(16).toString('hex');
        this._setControl(name, { token, client });
        return this._json(res, 200, { ok: true, token });
      }
      if (msg.action === 'release') {
        if (String(msg.token || '') !== this._controlToken(name)) {
          return this._json(res, 403, { ok: false, error: 'not the control holder' });
        }
        this._setControl(name, null);
        return this._json(res, 200, { ok: true });
      }
      return this._json(res, 400, { ok: false, error: 'bad action' });
    });
  }

  _handleInput(name, req, res) {
    if (!this._sendInput) return this._json(res, 501, { ok: false, error: 'input not available' });
    if (!this._jsonBody(req, res)) return;
    return this._readBody(req, res, (body) => {
      const msg = parseJsonObject(body);
      if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
      if (String(msg.token || '') !== this._controlToken(name)) {
        return this._json(res, 403, { ok: false, error: 'not the control holder' });
      }
      const out = this._sendInput(name, String(msg.data || ''));
      return this._json(res, out && out.ok ? 200 : 404, out || { ok: false });
    });
  }

  _handleResize(name, req, res) {
    if (!this._resizePty) return this._json(res, 501, { ok: false, error: 'resize not available' });
    if (!this._jsonBody(req, res)) return;
    return this._readBody(req, res, (body) => {
      const msg = parseJsonObject(body);
      if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
      if (String(msg.token || '') !== this._controlToken(name)) {
        return this._json(res, 403, { ok: false, error: 'not the control holder' });
      }
      const cols = parseInt(msg.cols, 10), rows = parseInt(msg.rows, 10);
      if (!(cols >= 20 && cols <= 500 && rows >= 5 && rows <= 300)) {
        return this._json(res, 400, { ok: false, error: 'bad dimensions' });
      }
      const out = this._resizePty(name, cols, rows);
      return this._json(res, out && out.ok ? 200 : 404, out || { ok: false });
    });
  }

  _handleDm(name, req, res) {
    if (!this._jsonBody(req, res)) return;
    return this._readBody(req, res, (body) => {
      const msg = parseJsonObject(body);
      if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
      const checked = validateSeatImages(msg.images);
      if (!checked.ok) return this._json(res, 400, checked);
      const text = String(msg.text || '').trim();
      if (!text && !checked.images.length) return this._json(res, 400, { ok: false, error: 'empty message' });
      const client = typeof msg.client === 'string' && DM_CLIENT_RE.test(msg.client) ? msg.client : null;
      const ref = msg.ref != null ? msg.ref : null;
      if (ref !== null && (typeof ref !== 'string' || !DM_CLIENT_REF_RE.test(ref))) return this._json(res, 400, { ok: false, error: 'bad ref' });
      const awaitMs = Number.isFinite(+msg.await) && +msg.await > 0 ? Math.min(+msg.await, DM_AWAIT_MAX_MS) : 0;
      const ts = new Date().toISOString();
      return Promise.resolve()
        .then(() => this._send(name, text, checked.images, client, awaitMs, ref))
        .then((out) => {
          const stamped = out.ok ? { ...out, ts } : out;
          const body = ref ? { ...stamped, ref } : stamped;
          this._json(res, out.turn ? 200 : out.queued ? 202 : out.ok ? 200 : (out.code || 404), body);
        })
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    }, DM_MAX_BODY);
  }

  _handleSessionDelete(name, res) {
    if (!this._killSession) return this._json(res, 501, { ok: false, error: 'delete not available' });
    return Promise.resolve()
      .then(() => this._killSession(name))
      .then((out) => this._json(res, out && out.ok ? 200 : 404, out || { ok: false, error: 'kill failed' }))
      .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
  }

  _handleAssistantVerb(cb, verb, name, res) {
    if (!cb) return this._json(res, 501, { ok: false, error: `${verb} not available` });
    return Promise.resolve()
      .then(() => cb(name))
      .then((out) => this._json(res, out && out.ok ? (out.state === 'sleeping' ? 202 : 200) : (out && out.code) || 409, out || { ok: false, error: `${verb} failed` }))
      .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
  }

  _handleSleep(name, res) {
    return this._handleAssistantVerb(this._sleepSession, 'sleep', name, res);
  }

  _handleWake(name, res) {
    return this._handleAssistantVerb(this._wakeSession, 'wake', name, res);
  }

  _handleMemory(name, res) {
    return this._handleAssistantVerb(this._exportMemory, 'memory', name, res);
  }

  _profileStatus(out) {
    return out && out.ok ? 200 : (out && out.code) || 400;
  }

  _handleProfileGet(name, req, res) {
    if (!this._getProfile) return this._json(res, 501, { ok: false, error: 'profile not available' });
    const wantsYaml = /\b(?:text|application)\/(?:x-)?yaml\b/i.test(String(req.headers.accept || ''));
    return Promise.resolve()
      .then(() => this._getProfile(name))
      .then((out) => {
        if (!wantsYaml || !out || !out.ok) return this._json(res, this._profileStatus(out), out || { ok: false, error: 'profile failed' });
        if (res.writableEnded) return;
        if (!out.profile) { res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(out.yaml);
      })
      .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
  }

  _handleProfileSet(name, req, url, res) {
    if (!this._setProfile) return this._json(res, 501, { ok: false, error: 'profile not available' });
    const mergeParam = url.searchParams.get('merge');
    if (mergeParam !== null && mergeParam !== '0' && mergeParam !== '1') return this._json(res, 400, { ok: false, error: 'bad merge (expected 0 or 1)' });
    const ctype = String(req.headers['content-type'] || '');
    const isYaml = /^(?:text|application)\/(?:x-)?yaml\b/i.test(ctype);
    if (!isYaml && !/^application\/json\b/i.test(ctype)) {
      return this._json(res, 415, { ok: false, error: 'Content-Type must be application/json or text/yaml' });
    }
    return this._readBody(req, res, (body) => {
      let input;
      if (isYaml) input = { yaml: body };
      else {
        const data = parseJsonObject(body);
        if (!data) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        input = { data };
      }
      Promise.resolve()
        .then(() => this._setProfile(name, input, { merge: mergeParam !== '0' }))
        .then((out) => this._json(res, this._profileStatus(out), out || { ok: false, error: 'profile failed' }))
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    });
  }

  _handleProfileDelete(name, res) {
    if (!this._deleteProfile) return this._json(res, 501, { ok: false, error: 'profile not available' });
    return Promise.resolve()
      .then(() => this._deleteProfile(name))
      .then((out) => this._json(res, this._profileStatus(out), out || { ok: false, error: 'profile failed' }))
      .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
  }

  _handleRestartSession(name, req, res) {
    if (!this._restartSession) return this._json(res, 501, { ok: false, error: 'restart not available' });
    if (!this._jsonBody(req, res)) return;
    return this._readBody(req, res, (body) => {
      const msg = body ? parseJsonObject(body) : {};
      if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
      Promise.resolve()
        .then(() => this._restartSession(name, { fresh: !!msg.fresh }))
        .then((out) => this._json(res, out && out.ok ? 200 : (Number.isInteger(out && out.code) ? out.code : 404), out || { ok: false, error: 'restart failed' }))
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    });
  }

  _handleArgsGet(name, res) {
    if (!this._getSessionArgs) return this._json(res, 501, { ok: false, error: 'args not available' });
    return Promise.resolve()
      .then(() => this._getSessionArgs(name))
      .then((out) => this._json(res, out && out.ok ? 200 : 404, out || { ok: false, error: 'not found' }))
      .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
  }

  _handleArgsPatch(name, req, res) {
    if (!this._setSessionArgs) return this._json(res, 501, { ok: false, error: 'args not available' });
    if (!this._jsonBody(req, res)) return;
    return this._readBody(req, res, (body) => {
      const msg = parseJsonObject(body);
      if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
      Promise.resolve()
        .then(() => this._setSessionArgs(name, msg))
        .then((out) => this._json(res, out && out.ok ? 200 : 404, out || { ok: false, error: 'setArgs failed' }))
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    });
  }

  // Resolved box-side: inject-skills materialize at spawn on the box, so the roster
  // and skill library must be the box's, not the viewer's.
  _handleSkillsGet(name, res) {
    if (!this._getSkillCatalog) return this._json(res, 501, { ok: false, error: 'skills not available' });
    return Promise.resolve()
      .then(() => this._getSkillCatalog(name))
      .then((out) => this._json(res, out && out.ok ? 200 : 404, out || { ok: false, error: 'not found' }))
      .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
  }

  _handleSkillsPatch(name, req, res) {
    if (!this._setSessionSkills) return this._json(res, 501, { ok: false, error: 'skills not available' });
    if (!this._jsonBody(req, res)) return;
    return this._readBody(req, res, (body) => {
      const msg = parseJsonObject(body);
      if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
      Promise.resolve()
        .then(() => this._setSessionSkills(name, msg.disabledSkills, msg.injectSkills))
        .then((out) => this._json(res, out && out.ok ? 200 : 404, out || { ok: false, error: 'setSkills failed' }))
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    });
  }

  _handleClientToken(name, req, res) {
    if (!this._setClientToken) return this._json(res, 501, { ok: false, error: 'client token not available' });
    if (!this._jsonBody(req, res)) return;
    return this._readBody(req, res, (body) => {
      const msg = parseJsonObject(body);
      if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
      Promise.resolve()
        .then(() => this._setClientToken(name, msg.token))
        .then((out) => this._json(res, out && out.ok ? 200 : ((out && out.code) || 409), out || { ok: false, error: 'set client token failed' }))
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    });
  }

  _readRaw(req, res, cb) {
    const chunks = [];
    let total = 0;
    let over = false;
    req.on('data', (chunk) => {
      if (over) return;
      total += chunk.length;
      if (total > IMPORT_CHUNK_MAX) {
        over = true;
        this._json(res, 413, { ok: false, error: `chunk exceeds the ${IMPORT_CHUNK_MAX} byte cap` });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', () => { over = true; });
    req.on('end', () => { if (!over) this._bodyCall(req, res, () => cb(Buffer.concat(chunks, total))); });
  }

  _handleImportBegin(req, res) {
    if (!this._jsonBody(req, res)) return;
    return this._readBody(req, res, (body) => {
      const msg = parseJsonObject(body);
      if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
      const name = msg.name;
      if (this._importCreate && typeof this._importCreate.check === 'function') {
        let taken;
        try { taken = this._importCreate.check(name); }
        catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
        if (taken && !taken.ok) return this._json(res, taken.code || 400, taken);
      }
      let out;
      try { out = this._seatImport.begin({ name, record: msg.record }); }
      catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
      return this._json(res, out && out.ok ? 200 : 400, out || { ok: false, error: 'begin failed' });
    });
  }

  _handleImportFile(id, relPath, req, res) {
    const range = req.headers && req.headers['content-range'];
    let offset = 0;
    if (range != null && String(range).trim() !== '') {
      const m = CONTENT_RANGE_RE.exec(String(range).trim());
      if (!m) return this._json(res, 400, { ok: false, error: 'bad Content-Range (expected bytes <start>-<end>/*)' });
      offset = Number(m[1]);
      if (!Number.isSafeInteger(offset)) return this._json(res, 400, { ok: false, error: 'bad Content-Range start' });
    }
    return this._readRaw(req, res, (bytes) => {
      let out;
      try { out = this._seatImport.putFile({ id, relPath, bytes, offset }); }
      catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
      return this._json(res, out && out.ok ? 200 : 400, out || { ok: false, error: 'putFile failed' });
    });
  }

  _handleImportCommit(id, res) {
    let pending = this._importCommits.get(id);
    if (!pending) {
      pending = this._runImportCommit(id).finally(() => this._importCommits.delete(id));
      this._importCommits.set(id, pending);
    }
    return pending.then(({ code, body }) => this._json(res, code, body));
  }

  _runImportCommit(id) {
    let out;
    try { out = this._seatImport.commit({ id }); }
    catch (e) { return Promise.resolve({ code: 500, body: { ok: false, error: e.message } }); }
    if (!out || !out.ok) return Promise.resolve({ code: 400, body: out || { ok: false, error: 'commit failed' } });
    const { name, record, installed, dropped } = out;
    return Promise.resolve()
      .then(() => this._importCreate({ name, record, installed, dropped }))
      .then((made) => {
        if (!made || !made.ok) {
          return { code: (made && made.code) || 500, body: { ok: false, error: (made && made.error) || 'create failed', installed } };
        }
        return {
          code: 200,
          body: {
            ok: true,
            name: made.name,
            pid: made.pid != null ? made.pid : null,
            cwd: made.cwd != null ? made.cwd : null,
            sessionId: made.sessionId != null ? made.sessionId : null,
            installed,
            dropped: made.dropped || dropped || [],
          },
        };
      })
      .catch((e) => ({ code: 500, body: { ok: false, error: e.message, installed } }));
  }

  _handleSuite(req, res, p, url) {
    const runner = this._suiteRunner;
    if (!runner) {
      const reason = this._suiteRunnerError();
      return this._json(res, 501, { ok: false, error: 'this node is not a test runner', ...(reason ? { reason } : {}) });
    }
    const call = { method: req.method, path: p + url.search, headers: req.headers };
    const route = suiteRoute(call);
    if (route.answer) return this._json(res, route.answer.status, route.answer.body);
    const answer = (extra) => suiteDispatch(runner, { ...call, ...extra })
      .then(({ status, body }) => this._json(res, status, body));
    if (route.row.body === 'raw') return this._readRaw(req, res, (bytes) => answer({ bytes }));
    if (route.row.body === 'json') {
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => answer({ body }), route.row.max);
    }
    return answer({});
  }

  _route(req, res) {
    if (!this._authGate(req, res)) return;
    const url = new URL(req.url, 'http://localhost');
    let p = url.pathname;

    // Optional mount prefix for path-based ingress routing (example.com/c →
    // this server). The page uses relative URLs, so it works at / and under the
    // prefix alike; the redirect makes the bare prefix resolve those correctly.
    const base = this._basePath;
    if (base) {
      if (p === base) {
        res.writeHead(301, { Location: `${base}/` });
        return res.end();
      }
      if (p.startsWith(`${base}/`)) p = p.slice(base.length);
    }
    if (req.suiteScoped && !(req.method === 'GET' && p === '/api/peer/hello') && !p.startsWith('/api/suite/')) {
      return this._json(res, 403, { ok: false, error: 'this token is scoped to suite jobs' });
    }
    if (req.opClient && !p.startsWith(OP_V1_PREFIX)) {
      return this._json(res, 403, { ok: false, error: 'this token is scoped to the operator protocol' });
    }
    if (p.startsWith(OP_V1_PREFIX) && this._isOpV1ActRoute(req, p)) return this._handleOpV1Act(req, res, p);
    if (p.startsWith(OP_V1_PREFIX)) return this._handleOpV1(req, res, p, url);
    if (p.startsWith('/api/suite/')) return this._handleSuite(req, res, p, url);

    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      return this._page(res);
    }
    if (req.method === 'GET' && p === '/api/resources') {
      return this._json(res, 200, { ok: true, version: RESOURCES_VERSION, resources: this._resources() });
    }
    if (req.method === 'GET' && p === '/api/sessions') {
      const state = url.searchParams.get('state');
      if (state !== null && state !== 'asleep' && state !== 'all') return this._json(res, 400, { ok: false, error: 'bad state (expected asleep or all)' });
      const want = url.searchParams.get('workspace');
      const live = state === 'asleep' ? [] : this._liveSessions();
      const asleep = state === null ? [] : ((this._listSleepers && this._listSleepers()) || []).map(s => ({ ...s, activity: 'asleep' }));
      let sessions = live.concat(asleep);
      if (want) sessions = sessions.filter(s => s && (s.workspace === want || s.workspaceId === want));
      return this._json(res, 200, { ok: true, sessions });
    }
    if (p.startsWith('/api/sessions/')) {
      const rest = p.slice('/api/sessions/'.length).split('/');
      let name;
      try { name = decodeURIComponent(rest[0]); }
      catch { return this._json(res, 400, { ok: false, error: 'bad session name' }); }
      const sub = rest.length > 1 ? rest.slice(1).join('/') : undefined;
      if (!NAME_RE.test(name) || (isReservedSeatName(name) && !isCliConfigSeatName(name))) return this._json(res, 400, { ok: false, error: 'bad session name' });
      if (req.method === 'GET' && sub === undefined) return this._handleSessionGet(name, res);
      if (req.method === 'GET' && sub === 'transcript') return this._handleTranscript(name, url, res);
      if (req.method === 'GET' && sub === 'describe') return this._handleDescribe(name, res);
      if (req.method === 'POST' && sub === 'query') return this._handleQuery(name, req, res);
      if (req.method === 'GET' && sub === 'attach') return this._handleAttach(name, req, res);
      if (req.method === 'POST' && sub === 'control') return this._handleControl(name, req, res);
      if (req.method === 'POST' && sub === 'input') return this._handleInput(name, req, res);
      if (req.method === 'POST' && sub === 'resize') return this._handleResize(name, req, res);
      if (req.method === 'POST' && sub === 'dm') return this._handleDm(name, req, res);
      if (req.method === 'DELETE' && sub === undefined) return this._handleSessionDelete(name, res);
      if (req.method === 'POST' && sub === 'restart') return this._handleRestartSession(name, req, res);
      if (req.method === 'GET' && sub === 'args') return this._handleArgsGet(name, res);
      if (req.method === 'PATCH' && sub === 'args') return this._handleArgsPatch(name, req, res);
      if (req.method === 'GET' && sub === 'skills') return this._handleSkillsGet(name, res);
      if (req.method === 'PATCH' && sub === 'skills') return this._handleSkillsPatch(name, req, res);
      if (req.method === 'POST' && sub === 'sleep') return this._handleSleep(name, res);
      if (req.method === 'POST' && sub === 'wake') return this._handleWake(name, res);
      if (req.method === 'GET' && sub === 'memory') return this._handleMemory(name, res);
      if (req.method === 'GET' && sub === 'memory/profile') return this._handleProfileGet(name, req, res);
      if ((req.method === 'PUT' || req.method === 'PATCH') && sub === 'memory/profile') return this._handleProfileSet(name, req, url, res);
      if (req.method === 'DELETE' && sub === 'memory/profile') return this._handleProfileDelete(name, res);
      if (req.method === 'PUT' && sub === 'client-token') return this._handleClientToken(name, req, res);
      return this._json(res, 404, { ok: false, error: 'not found' });
    }
    if (req.method === 'GET' && p === '/api/workspaces') {
      if (!this._listWorkspaces) return this._json(res, 501, { ok: false, error: 'workspaces not available' });
      const workspaces = (this._listWorkspaces() || []).map(w => ({
        id: w.id, name: w.name, open: !!w.open, lastFocusedAt: w.lastFocusedAt != null ? w.lastFocusedAt : null,
      }));
      return this._json(res, 200, { ok: true, workspaces });
    }
    if (p.startsWith('/api/assistant/')) return this._handleAssistant(req, res, p, url);
    if (req.method === 'GET' && p === '/api/events') {
      return this._sse(req, res);
    }
    // ---- Peer protocol (headless-first: usable with no window open) ----
    // Identity comes from response content, never from the port — SSH
    // tunnels make every peer look like localhost.
    if (req.method === 'GET' && p === '/api/peer/hello') {
      if (req.suiteScoped) {
        return this._json(res, 200, {
          ok: true, app: 'clodex', host: this._hostLabel, version: this._version, bootId: BOOT_ID,
          caps: this._suiteRunner ? ['suite'] : [], scope: 'suite',
        });
      }
      const caps = ['transcript', 'transcript-since', 'transcript-after', 'send'];
      if (this._getAttachInfo) caps.push('attach');
      if (this._sendInput) caps.push('control');
      if (this._query) caps.push('query');
      caps.push('filed');
      if (this._createSession) {
        caps.push('create'); // covers create + kill + restart (ship together)
        // create2 = this box accepts the FULL-param create body + serves
        // /api/catalogs (M5). A separate string so old clients ignore it and keep
        // the bare {name,type,cwd} behavior; on this version 'create' ⇒ 'create2'.
        caps.push('create2');
      }
      if (this._getSessionArgs) caps.push('args');   // remote session config editing — args + skills pairs, ship together under one cap
      if (this._deliverDm) caps.push('dm'); // inbound DM + outbox claim (federation)
      if (this._receiveRoster) caps.push('relay'); // accepts a hub-pushed relay roster (hub-relay federation)
      if (this._wtermOpen) caps.push('shell'); // peer terminal — present only while a peer holds the grant
      if (this._notifications) caps.push('inbox');
      if (this._notifications && this._openRequests && this._replyNote) caps.push('requests');
      if (this._voiceCapable) caps.push('voice');
      if (this._seatImport && this._importCreate) caps.push('import');
      if (this._sleepSession && this._wakeSession) caps.push('assistant');
      if (this._suiteRunner) caps.push('suite');
      if (this._suiteDesk) caps.push('suite-pull');
      if (this._offerFor && this._receiveOffers) caps.push('offers');
      caps.push('resources');
      caps.push('images');
      caps.push('transcript-images');
      const hello = {
        ok: true, app: 'clodex', host: this._hostLabel,
        version: this._version, bootId: BOOT_ID, caps,
        platform: process.platform,
        srcDir: this._srcDir,
        dmOrigins: this._listDmOrigins ? this._listDmOrigins() : [],
        // `tokenGated` says a token is REQUIRED, never what it is. The token itself is
        // deliberately NOT advertised: hello is open on the loopback-no-token deployment.
        webHost: this._webHost(),
        // Present-and-null on every version that has the field at all, so a
        // consumer distinguishes "this box has no wirescope" from "this box is
        // too old to say" — both mean no forward, but only one is a bug report.
        wirescope: this._wirescope(),
      };
      const origin = url.searchParams.get('origin');
      if (this._noteDialer && origin && NAME_RE.test(origin)) {
        try { this._noteDialer(origin); } catch {}
      }
      const offers = this._helloOffers(origin);
      if (offers) hello.offers = offers;
      return this._json(res, 200, hello);
    }
    // ---- Peer terminal (t219) ----
    // A shell on THIS box, driven from a peer. Everything below exists only
    // while remote-wiring passed the callbacks, so a box whose operator never
    // granted it answers 501 and never advertised `shell` in the first place.
    //
    // The seat is the BARE session name: the consumer keys its peer sessions
    // `name@peerId` and splits before it builds the URL, so the `@` never
    // arrives here. NAME_RE is the same grammar the local seat resolver uses,
    // which is what makes a valid wire seat a valid local one.
    if (req.method === 'GET' && p.startsWith('/api/wterm/')) {
      if (!this._wtermOpen) return this._json(res, 501, { ok: false, error: 'terminal sharing is not enabled on this box' });
      const seat = decodeSeg(p.slice('/api/wterm/'.length));
      if (seat == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!NAME_RE.test(seat)) return this._json(res, 400, { ok: false, error: 'bad seat' });
      let info;
      // `attached` is read BEFORE this stream joins the set, and it is the half
      // of the announce decision that only the server knows: remote-wiring can
      // see that the PTY already existed, but not whether anyone was still
      // watching it. A reconnect after a genuine detach must still announce —
      // that is a new remote party — so "the shell was already running" alone
      // would silence a real event.
      const watched = this._wterm.get(seat);
      try { info = this._wtermOpen(seat, { attached: !!(watched && watched.size) }); }
      catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
      // A refusal that is a CONFIG BIT of this box answers 501, the same as an
      // absent callback above; only a genuinely missing seat is 404. The
      // consumer reads the status, not the body — it discards non-200 bodies —
      // so the status IS the refusal code, and "drawer services are off here"
      // arriving as 404 would tell the operator to go look for a session that
      // was never the problem.
      if (!info || !info.ok) {
        const config = !!(info && info.code === 'no-services');
        return this._json(res, config ? 501 : 404, info || { ok: false, error: 'no terminal for that seat' });
      }
      this._sseRaw(req, res);
      let set = this._wterm.get(seat);
      if (!set) { set = new Set(); this._wterm.set(seat, set); }
      set.add(res);
      this._notifyWtermStreams();
      req.on('close', () => {
        const cur = this._wterm.get(seat);
        if (!cur) return;
        cur.delete(res);
        if (cur.size === 0) this._wterm.delete(seat);
        this._notifyWtermStreams();
      });
      const hello = {
        b64: (info.scrollback || Buffer.alloc(0)).toString('base64'),
        cols: info.cols || 80, rows: info.rows || 24,
      };
      try { res.write(`event: replay\ndata: ${JSON.stringify(hello)}\n\n`); } catch {}
      return undefined;
    }
    if (req.method === 'POST' && p.startsWith('/api/wterm-input/')) {
      if (!this._wtermInput) return this._json(res, 501, { ok: false, error: 'terminal sharing is not enabled on this box' });
      const seat = decodeSeg(p.slice('/api/wterm-input/'.length));
      if (seat == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!NAME_RE.test(seat)) return this._json(res, 400, { ok: false, error: 'bad seat' });
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        // Re-read the handler HERE, not above. `_readBody` calls back from
        // `req.on('end')`, which runs outside `_route`'s try/catch, and main.js
        // rethrows an uncaughtException — so calling a handler that revocation
        // nulled while the body was in flight crashes the whole app, and a
        // caller who dribbles bytes chooses how long that window stays open.
        // Capturing the callback before `_readBody` would close the crash and
        // reopen the revocation hole: the shell would keep taking keystrokes
        // after the grant was withdrawn. Both ends must be checked, at the
        // moment of use.
        if (!this._wtermInput) return this._json(res, 501, { ok: false, error: 'terminal sharing is not enabled on this box' });
        // An open stream is a PRECONDITION of remote input, not a decoration
        // beside it. `_wterm` is the same Map `_notifyWtermStreams` reports
        // from, so refusing here is what makes the sidebar's mark mean "a peer
        // can type into this seat" rather than "a peer is looking at it".
        // Without the check a caller that never opened `/api/wterm/:seat`
        // reaches the shell anyway: the Map is untouched so no report fires,
        // and the announce lives in the open path so it never runs. Re-read at
        // the moment of use for the same reason as the callback above — the
        // last stream can go away while the body is still arriving.
        if (!this._wtermAttached(seat)) return this._json(res, 409, { ok: false, error: 'no open terminal stream for that seat' });
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        // Keystrokes pass through as OPAQUE BYTES and are deliberately not vetted
        // here: this is a terminal, and a person typing `^C` means it. What IS
        // vetted, on both ends, is geometry and the seat.
        const out = this._wtermInput(seat, String(msg.data || ''));
        return this._json(res, out && out.ok ? 200 : 404, out || { ok: false });
      });
    }
    if (req.method === 'POST' && p.startsWith('/api/wterm-resize/')) {
      if (!this._wtermResize) return this._json(res, 501, { ok: false, error: 'terminal sharing is not enabled on this box' });
      const seat = decodeSeg(p.slice('/api/wterm-resize/'.length));
      if (seat == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!NAME_RE.test(seat)) return this._json(res, 400, { ok: false, error: 'bad seat' });
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        // Same deferral, same re-read, same attachment precondition — see
        // wterm-input above. Geometry is not a keystroke, but a resize reaches
        // the operator's own shell and moves what is on their screen, so it is
        // remote input by every measure that matters here.
        if (!this._wtermResize) return this._json(res, 501, { ok: false, error: 'terminal sharing is not enabled on this box' });
        if (!this._wtermAttached(seat)) return this._json(res, 409, { ok: false, error: 'no open terminal stream for that seat' });
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        const cols = parseInt(msg.cols, 10), rows = parseInt(msg.rows, 10);
        if (!(cols >= 20 && cols <= 500 && rows >= 5 && rows <= 300)) {
          return this._json(res, 400, { ok: false, error: 'bad dimensions' });
        }
        const out = this._wtermResize(seat, cols, rows);
        return this._json(res, out && out.ok ? 200 : 404, out || { ok: false });
      });
    }
    if (req.method === 'POST' && p.startsWith('/api/wterm-close/')) {
      if (!this._wtermClose) return this._json(res, 501, { ok: false, error: 'terminal sharing is not enabled on this box' });
      const seat = decodeSeg(p.slice('/api/wterm-close/'.length));
      if (seat == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!NAME_RE.test(seat)) return this._json(res, 400, { ok: false, error: 'bad seat' });
      // Detach, never kill: the shell belongs to the operator of THIS box and
      // their own tab is showing it. A remote party closing its view must not
      // take the local operator's terminal with it.
      this.dropWterm(seat, 'detached');
      let out;
      try { out = this._wtermClose(seat); } catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
      return this._json(res, 200, out || { ok: true });
    }
    // Full app relaunch (sessions resume per the normal quit/restore
    // lifecycle). The response is written BEFORE the restart fires — the
    // server dies with the app, so a late reply would never arrive. POST
    // only; the page fronts it with a confirm.
    if (req.method === 'POST' && p === '/api/restart') {
      if (!this._restartApp) return this._json(res, 501, { ok: false, error: 'restart not available' });
      const why = this._restartUnavailable ? this._restartUnavailable() : null;
      if (why) return this._json(res, 409, { ok: false, error: why });
      return this._readBody(req, res, (body) => {
        let msg = {};
        if (body.trim()) {
          if (!this._jsonBody(req, res)) return;
          msg = parseJsonObject(body);
          if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        }
        const wait = msg.wait === true;
        const cutJobs = msg.cutJobs === true;
        if (wait && cutJobs) return this._json(res, 400, { ok: false, error: 'wait and cutJobs cannot both be set' });
        const plan = this._restartApp({ wait, cutJobs });
        if (!plan || !plan.status) return this._json(res, 200, { ok: true });
        this._json(res, plan.status, plan.body);
        if (plan.go) plan.go();
      });
    }
    // Bare {name,type,cwd} stays valid (compat); the whole parsed body is forwarded
    // unvalidated so the owner maps it and drops what never crosses.
    if (req.method === 'POST' && p === '/api/sessions') {
      if (!this._createSession) return this._json(res, 501, { ok: false, error: 'create not available' });
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        if (typeof msg.name === 'string' && isReservedSeatName(msg.name.trim())) return this._json(res, 400, { ok: false, error: reservedSeatError(msg.name.trim()) });
        if (typeof msg.name === 'string' && isReservedSenderName(msg.name.trim())) return this._json(res, 400, { ok: false, error: reservedSenderError(msg.name.trim()) });
        Promise.resolve()
          .then(() => this._createSession(msg))
          .then((out) => this._json(res, out && out.ok ? 200 : (out && out.code) || 400, out || { ok: false, error: 'create failed' }))
          .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
      });
    }
    if (p.startsWith('/api/import/')) {
      if (!this._seatImport || !this._importCreate) return this._json(res, 501, { ok: false, error: 'import not supported' });
      if (req.method === 'POST' && p === '/api/import/begin') return this._handleImportBegin(req, res);
      const rest = p.slice('/api/import/'.length).split('/');
      const id = rest[0];
      if (!IMPORT_ID_RE.test(id)) return this._json(res, 400, { ok: false, error: `unknown staging '${id}'` });
      if (req.method === 'DELETE' && rest.length === 1) {
        let out;
        try { out = this._seatImport.abort({ id }); }
        catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
        return this._json(res, out && out.ok ? 200 : 400, out || { ok: false, error: 'abort failed' });
      }
      if (req.method === 'POST' && rest.length === 2 && rest[1] === 'commit') {
        return this._handleImportCommit(id, res);
      }
      if (req.method === 'PUT' && rest.length > 2 && rest[1] === 'file') {
        let relPath;
        try { relPath = rest.slice(2).map((seg) => decodeURIComponent(seg)).join('/'); }
        catch { return this._json(res, 400, { ok: false, error: 'bad file path' }); }
        return this._handleImportFile(id, relPath, req, res);
      }
      return this._json(res, 404, { ok: false, error: 'not found' });
    }
    if (req.method === 'GET' && p === '/api/node/logs') {
      if (!this._nodeLogFile) return this._json(res, 501, { ok: false, error: 'node logs not available' });
      const asked = parseInt(url.searchParams.get('limit'), 10) || 100;
      const limit = Math.min(Math.max(asked, 1), NODE_LOG_MAX_LINES);
      let file = null;
      try { file = this._nodeLogFile(); } catch { file = null; }
      const lines = file ? readLogTail(fs, file, limit) : [];
      return this._json(res, 200, { ok: true, lines });
    }
    if (req.method === 'GET' && p === '/api/catalogs') {
      if (!this._getCatalogs) return this._json(res, 501, { ok: false, error: 'catalogs not available' });
      return Promise.resolve()
        .then(() => this._getCatalogs())
        .then((cat) => this._json(res, 200, { ok: true, catalogs: cat || {} }))
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    }
    if (req.method === 'POST' && p === '/api/dm') {
      if (!this._deliverDm) return this._json(res, 501, { ok: false, error: 'dm not available' });
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        const to = String(msg.to || '');
        const from = String(msg.from || '');
        const origin = String(msg.origin || '');
        const text = typeof msg.body === 'string' ? msg.body : '';
        if (!NAME_RE.test(to)) return this._json(res, 400, { ok: false, error: 'bad target name' });
        // `from` may be bare (a direct DM) or fully-qualified `name@origin` (the
        // terminal leg of a relayed DM — `from` is sacred, carried through unchanged
        // from the originating spoke). deliverDm keys the senderTag off the '@'.
        if (!isQualifiedSender(from)) return this._json(res, 400, { ok: false, error: 'bad sender name' });
        if (!NAME_RE.test(origin)) return this._json(res, 400, { ok: false, error: 'bad origin' });
        if (!text) return this._json(res, 400, { ok: false, error: 'empty message' });
        if (text.length > MAX_BODY) return this._json(res, 413, { ok: false, error: 'message too large' });
        const ref = msg.ref == null ? null : msg.ref;
        if (ref !== null && (typeof ref !== 'string' || !DM_REF_RE.test(ref))) return this._json(res, 400, { ok: false, error: 'bad ref' });
        const task = msg.task == null ? null : msg.task;
        const sandboxTask = task !== null && isSandboxEnvelope(task);
        if (task !== null && !sandboxTask && !isDoneTaskEnvelope(task)) {
          return this._json(res, 400, { ok: false, error: 'bad task envelope' });
        }
        Promise.resolve()
          .then(() => this._deliverDm({ to, from, origin, body: text, urgent: msg.urgent === true, ...(ref ? { ref } : {}), ...(task ? { task: sandboxTask ? { kind: 'sandbox', verb: task.verb, args: task.args, ...(typeof task.body === 'string' ? { body: task.body } : {}) } : { kind: 'done', id: task.id } } : {}) }))
          .then((out) => {
            const resp = out || { ok: false, error: 'delivery failed' };
            this._json(res, resp.ok ? 200 : 404, ref ? { ...resp, ref } : resp);
          })
          .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
      });
    }
    if (p.startsWith('/api/suite-desk/')) return this._handleSuiteDesk(req, res, p, url);
    if (req.method === 'POST' && p === '/api/dm/claim') {
      if (!this._claimDms) return this._json(res, 501, { ok: false, error: 'dm not available' });
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        const origin = String(msg.origin || '');
        if (!NAME_RE.test(origin)) return this._json(res, 400, { ok: false, error: 'bad origin' });
        Promise.resolve()
          .then(() => this._claimDms(origin))
          .then((messages) => {
            const waiting = this._listDmOrigins ? this._listDmOrigins() : null;
            const more = Array.isArray(waiting) && waiting.includes(origin);
            this._json(res, 200, { ok: true, messages: Array.isArray(messages) ? messages : [], ...(more ? { more: true } : {}) });
          })
          .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
      });
    }
    // `via` is the calling hub's own label — HTTP does not self-identify the caller.
    // Full replacement of the spoke's via-table, not a delta.
    if (req.method === 'POST' && p === '/api/peer/roster') {
      if (!this._receiveRoster) return this._json(res, 501, { ok: false, error: 'relay not available' });
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        if (!relayVersionOk(msg.rv)) return this._json(res, 400, { ok: false, error: 'unsupported relay version' });
        const via = String(msg.via || '');
        if (!NAME_RE.test(via)) return this._json(res, 400, { ok: false, error: 'bad via' });
        // Sanitize the roster wire value into trusted shape before it's cached:
        // both name and origin must be name-charset (they become dm targets/keys).
        // A row whose origin IS `via` is the hub's own agent: kept, and kept off
        // the relay path by two guards elsewhere — docs/notes/remote.md.
        const rosterIn = Array.isArray(msg.roster) ? msg.roster : [];
        const roster = [];
        for (const e of rosterIn) {
          if (!e || typeof e !== 'object') continue;
          const name = String(e.name || '');
          const origin = String(e.origin || '');
          const type = isAgentType(e.type) ? e.type : 'claude';
          if (!NAME_RE.test(name) || !NAME_RE.test(origin)) continue;
          roster.push({ name, origin, type });
        }
        Promise.resolve()
          .then(() => this._receiveRoster({ via, roster }))
          .then(() => this._json(res, 200, { ok: true }))
          .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
      });
    }
    if (req.method === 'POST' && p === '/api/peer/offers') {
      if (!this._receiveOffers) return this._json(res, 501, { ok: false, error: 'offers not available' });
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        if (msg.v !== OFFERS_WIRE_VERSION) return this._json(res, 400, { ok: false, error: 'unsupported offers version' });
        const from = typeof msg.from === 'string' ? msg.from : '';
        if (!NAME_RE.test(from)) return this._json(res, 400, { ok: false, error: 'bad from' });
        const offers = sanitizeWireOffers(msg);
        if (!offers) return this._json(res, 400, { ok: false, error: 'bad offer' });
        Promise.resolve()
          .then(() => this._receiveOffers({ from, own: offers.own }))
          .then((stored) => (stored === false
            ? this._json(res, 503, { ok: false, error: 'offers directory full' })
            : this._json(res, 200, { ok: true })))
          .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
      });
    }
    if (req.method === 'GET' && p === '/api/offers') {
      if (!this._listOffers) return this._json(res, 501, { ok: false, error: 'offers not available' });
      let listed;
      try { listed = this._listOffers() || {}; } catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
      const { own = null, offers = [] } = listed;
      return this._json(res, 200, { ok: true, own, offers });
    }
    if (req.method === 'GET' && p === '/api/testjobs') {
      if (!this._listTestjobs) return this._json(res, 501, { ok: false, error: 'testjobs not available' });
      return Promise.resolve()
        .then(() => this._listTestjobs())
        .then((got) => {
          const { enabled = false, snapshot = null, picks } = got || {};
          return this._json(res, 200, { ok: true, enabled: !!enabled, snapshot, ...(Array.isArray(picks) ? { picks } : {}) });
        })
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    }
    if (req.method === 'POST' && (p === '/api/testjobs/slots' || p === '/api/testjobs/exclusive')) {
      const field = p === '/api/testjobs/slots' ? 'slots' : 'exclusive';
      const setter = field === 'slots' ? this._setTestjobSlots : this._setTestjobExclusive;
      if (!setter) return this._json(res, 501, { ok: false, error: 'testjobs not available' });
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        let got;
        try { got = setter(msg[field]); } catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
        if (!got || !got.ok) return this._json(res, (got && got.status) || 500, { ok: false, error: (got && got.error) || 'no answer' });
        return this._json(res, 200, got);
      });
    }
    if (req.method === 'POST' && p === '/api/testjobs/box-args') {
      if (!this._setTestjobBoxArgs) return this._json(res, 501, { ok: false, error: 'testjobs not available' });
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        let got;
        try { got = this._setTestjobBoxArgs({ boxArgs: msg.boxArgs, boxArgsLabel: msg.boxArgsLabel }); } catch (e) { return this._json(res, 500, { ok: false, error: e.message }); }
        if (!got || !got.ok) return this._json(res, (got && got.status) || 500, { ok: false, error: (got && got.error) || 'no answer' });
        return this._json(res, 200, got);
      });
    }
    if (req.method === 'GET' && p.startsWith('/api/testjobs/')) {
      const [rawId, sub, ...extra] = p.slice('/api/testjobs/'.length).split('/');
      if (!(sub === 'output') || extra.length) return this._json(res, 404, { ok: false, error: 'not found' });
      if (!this._readTestjobOutput) return this._json(res, 501, { ok: false, error: 'testjobs not available' });
      const id = decodeSeg(rawId);
      if (!id || !TESTJOB_ID_RE.test(id)) return this._json(res, 400, { ok: false, error: 'bad job id' });
      const stream = url.searchParams.get('stream') || 'stdout';
      if (stream !== 'stdout' && stream !== 'stderr') return this._json(res, 400, { ok: false, error: 'bad stream' });
      const num = (key) => {
        const raw = url.searchParams.get(key);
        if (raw == null || raw === '') return null;
        return /^\d{1,15}$/.test(raw) ? Number(raw) : NaN;
      };
      const offset = num('offset');
      const length = num('length');
      if (Number.isNaN(offset)) return this._json(res, 400, { ok: false, error: 'bad offset' });
      if (Number.isNaN(length)) return this._json(res, 400, { ok: false, error: 'bad length' });
      const opts = { stream, offset };
      if (length != null) opts.length = length;
      return Promise.resolve()
        .then(() => this._readTestjobOutput(id, opts))
        .then((got) => {
          if (!got || !got.ok) {
            return this._json(res, (got && got.status) || 500, { ok: false, error: (got && got.error) || 'no answer' });
          }
          return this._json(res, 200, got);
        })
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    }
    if (req.method === 'GET' && p === '/api/peers') {
      if (!this._listPeers) return this._json(res, 501, { ok: false, error: 'peers not available' });
      const peers = (this._listPeers() || []).map(({ sessions, ...rest }) => rest);
      return this._json(res, 200, { ok: true, peers });
    }
    if (req.method === 'GET' && p.startsWith('/api/peers/')) {
      if (!this._listPeers) return this._json(res, 501, { ok: false, error: 'peers not available' });
      const id = decodeSeg(p.slice('/api/peers/'.length));
      if (id == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!NAME_RE.test(id)) return this._json(res, 400, { ok: false, error: 'bad peer id' });
      const peer = this._getPeer ? this._getPeer(id) : null;
      if (!peer) return this._json(res, 404, { ok: false, error: 'Peer not found' });
      return this._json(res, 200, { ok: true, peer });
    }
    if (req.method === 'GET' && p === '/api/teams') {
      if (!this._listTeams) return this._json(res, 501, { ok: false, error: 'teams not available' });
      return this._json(res, 200, { ok: true, teams: this._listTeams() || [] });
    }
    if (req.method === 'GET' && p.startsWith('/api/teams/')) {
      if (!this._listTeams) return this._json(res, 501, { ok: false, error: 'teams not available' });
      const name = decodeSeg(p.slice('/api/teams/'.length));
      if (name == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!NAME_RE.test(name)) return this._json(res, 400, { ok: false, error: 'bad team name' });
      const team = this._getTeam ? this._getTeam(name) : null;
      if (!team) return this._json(res, 404, { ok: false, error: 'Team not found' });
      return this._json(res, 200, { ok: true, team });
    }
    if (req.method === 'GET' && p === '/api/tickets') {
      if (!this._listTickets) return this._json(res, 501, { ok: false, error: 'tickets not available' });
      const team = url.searchParams.get('team');
      if (team != null && !NAME_RE.test(team)) return this._json(res, 400, { ok: false, error: 'bad team name' });
      const state = url.searchParams.get('state') || 'all';
      if (!TICKET_STATES.includes(state)) {
        return this._json(res, 400, { ok: false, error: `bad state "${state}" — one of ${TICKET_STATES.join(', ')}` });
      }
      let tickets = this._ticketRows(team);
      if (state !== 'all') tickets = tickets.filter((t) => t && t.state === state);
      if (url.searchParams.get('view') === 'board') return this._json(res, 200, { ok: true, ...boardAnswer(tickets) });
      return this._json(res, 200, { ok: true, tickets });
    }
    if (req.method === 'GET' && p.startsWith('/api/tickets/')) {
      if (!this._listTickets) return this._json(res, 501, { ok: false, error: 'tickets not available' });
      const id = decodeSeg(p.slice('/api/tickets/'.length));
      if (id == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!TICKET_ID_RE.test(id)) return this._json(res, 400, { ok: false, error: 'bad ticket id' });
      const team = url.searchParams.get('team');
      if (team != null && !NAME_RE.test(team)) return this._json(res, 400, { ok: false, error: 'bad team name' });
      const hits = this._ticketHits(id, team);
      if (hits.length > 1) {
        return this._json(res, 400, {
          ok: false, error: 'ambiguous ticket id', candidates: hits.map((t) => t.team),
        });
      }
      if (!hits.length) return this._json(res, 404, { ok: false, error: 'Ticket not found' });
      return this._json(res, 200, { ok: true, ticket: hits[0] });
    }
    if (req.method === 'GET' && p === '/api/sandboxes') {
      if (!this._listSandboxes) return this._json(res, 501, { ok: false, error: 'sandboxes not available' });
      return this._json(res, 200, { ok: true, sandboxes: this._listSandboxes() || [] });
    }
    if (req.method === 'GET' && p.startsWith('/api/sandboxes/')) {
      if (!this._listSandboxes) return this._json(res, 501, { ok: false, error: 'sandboxes not available' });
      const id = decodeSeg(p.slice('/api/sandboxes/'.length));
      if (id == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!BOX_ID_RE.test(id)) return this._json(res, 400, { ok: false, error: 'bad sandbox id' });
      return Promise.resolve()
        .then(() => (this._getSandbox ? this._getSandbox(id) : null))
        .then((sandbox) => (sandbox
          ? this._json(res, 200, { ok: true, sandbox })
          : this._json(res, 404, { ok: false, error: 'Sandbox not found' })))
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    }
    if (req.method === 'GET' && p === '/api/agents') {
      if (!this._listAgents) return this._json(res, 501, { ok: false, error: 'agents not available' });
      return this._json(res, 200, { ok: true, agents: this._listAgents() || [] });
    }
    if (req.method === 'GET' && p.startsWith('/api/agents/')) {
      if (!this._listAgents) return this._json(res, 501, { ok: false, error: 'agents not available' });
      const name = decodeSeg(p.slice('/api/agents/'.length));
      if (name == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!NAME_RE.test(name)) return this._json(res, 400, { ok: false, error: 'bad agent name' });
      const content = this._getAgent ? this._getAgent(name) : null;
      if (content == null) return this._json(res, 404, { ok: false, error: 'Agent not found' });
      return this._json(res, 200, { ok: true, agent: { name, content } });
    }
    if (req.method === 'GET' && p === '/api/docs') {
      if (!this._listDocs) return this._json(res, 501, { ok: false, error: 'docs not available' });
      const rawQ = url.searchParams.get('q');
      const q = rawQ == null ? '' : String(rawQ);
      if (q.trim()) {
        if (!this._searchDocs) return this._json(res, 501, { ok: false, error: 'docs not available' });
        const rawLimit = parseInt(url.searchParams.get('limit'), 10);
        const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, rawLimit)) : 20;
        let hits;
        try { hits = this._searchDocs(q, limit) || []; }
        catch { return this._json(res, 500, { ok: false, error: 'docs unavailable' }); }
        return this._json(res, 200, {
          ok: true,
          hits: hits.map((h) => ({
            name: h && h.name, title: h && h.title, heading: h && h.heading,
            slug: h && h.slug, snippet: h && h.snippet,
          })),
        });
      }
      let docs;
      try { docs = this._listDocs() || []; }
      catch { return this._json(res, 500, { ok: false, error: 'docs unavailable' }); }
      return this._json(res, 200, {
        ok: true,
        docs: docs.map((d) => ({ name: d && d.name, title: d && d.title, section: d && d.section })),
      });
    }
    if (req.method === 'GET' && p.startsWith('/api/docs/')) {
      if (!this._listDocs) return this._json(res, 501, { ok: false, error: 'docs not available' });
      const name = decodeSeg(p.slice('/api/docs/'.length));
      if (name == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!NAME_RE.test(name)) return this._json(res, 400, { ok: false, error: 'bad doc name' });
      const rawSection = url.searchParams.get('section');
      if (rawSection != null && String(rawSection).trim()) {
        const slug = String(rawSection);
        if (!this._getDocSection) return this._json(res, 501, { ok: false, error: 'docs not available' });
        let hit;
        try { hit = this._getDocSection(name, slug); }
        catch { return this._json(res, 500, { ok: false, error: 'docs unavailable' }); }
        if (hit == null) {
          let page;
          try { page = this._getDoc ? this._getDoc(name) : null; }
          catch { return this._json(res, 500, { ok: false, error: 'docs unavailable' }); }
          return this._json(res, 404, {
            ok: false, error: page == null ? 'no such doc' : 'no such section',
          });
        }
        return this._json(res, 200, {
          ok: true,
          doc: {
            name: hit.name, title: hit.title, section: hit.section,
            slug: hit.slug, content: hit.content,
          },
        });
      }
      if (!this._getDoc) return this._json(res, 501, { ok: false, error: 'docs not available' });
      let doc;
      try { doc = this._getDoc(name); }
      catch { return this._json(res, 500, { ok: false, error: 'docs unavailable' }); }
      if (doc == null) return this._json(res, 404, { ok: false, error: 'no such doc' });
      return this._json(res, 200, {
        ok: true,
        doc: { name: doc.name, title: doc.title, section: doc.section, content: doc.content },
      });
    }
    if (req.method === 'GET' && p === '/api/worktrees') {
      if (!this._listWorktrees) return this._json(res, 501, { ok: false, error: 'worktrees not available' });
      const repo = url.searchParams.get('repo');
      if (!repo || !path.isAbsolute(repo)) {
        return this._json(res, 400, { ok: false, error: 'repo must be an absolute path' });
      }
      return Promise.resolve()
        .then(() => this._listWorktrees(repo))
        .then((out) => (out && out.ok
          ? this._json(res, 200, { ok: true, repo: out.repo || repo, worktrees: out.worktrees || [] })
          : this._json(res, 404, { ok: false, error: (out && out.error) || 'Not inside a git repository' })))
        .catch((e) => this._json(res, 500, { ok: false, error: e.message }));
    }
    if (req.method === 'GET' && p === '/api/inbox') {
      if (!this._notifications) return this._json(res, 501, { ok: false, error: 'inbox not available' });
      const rawLimit = parseInt(url.searchParams.get('limit'), 10);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, rawLimit)) : 50;
      const rawBefore = parseInt(url.searchParams.get('before'), 10);
      const before = Number.isFinite(rawBefore) ? rawBefore : null;
      const page = this._notifications.page({ limit, before });
      const unread = this._notifications.unreadCount();
      if (!this._openRequests) return this._json(res, 200, { ok: true, notes: page.items, unread });
      const { requests, open, at, blindSeats } = this._openRequests.summary();
      return this._json(res, 200, {
        ok: true, notes: page.items.map(annotateNote), unread, requests, open, at, blindSeats,
      });
    }
    if (req.method === 'GET' && p === '/api/inbox/unread') {
      if (!this._notifications) return this._json(res, 501, { ok: false, error: 'inbox not available' });
      const unread = this._notifications.unreadCount();
      if (!this._openRequests) return this._json(res, 200, { ok: true, unread });
      return this._json(res, 200, { ok: true, unread, open: this._openRequests.count().open });
    }
    if (req.method === 'POST' && p.startsWith('/api/inbox/reply/')) {
      if (!this._notifications) return this._json(res, 501, { ok: false, error: 'inbox not available' });
      if (!this._replyNote) return this._json(res, 501, { ok: false, error: 'reply not available' });
      const id = decodeSeg(p.slice('/api/inbox/reply/'.length));
      if (id == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        const text = typeof msg.text === 'string' ? msg.text : '';
        const client = typeof msg.client === 'string' && DM_CLIENT_RE.test(msg.client) ? msg.client : null;
        let out;
        try { out = this._replyNote(id, text, client); } catch (e) {
          return this._json(res, 500, { ok: false, error: `reply failed: ${(e && e.message) || e}` });
        }
        if (!out) out = { ok: false, code: 'unavailable', error: 'reply failed' };
        return this._json(res, out.ok ? 200 : (REPLY_STATUS[out.code] || 409), out);
      });
    }
    if (req.method === 'POST' && p.startsWith('/api/inbox/read/')) {
      if (!this._notifications) return this._json(res, 501, { ok: false, error: 'inbox not available' });
      const id = decodeSeg(p.slice('/api/inbox/read/'.length));
      if (id == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!this._notifications.markRead(id)) return this._json(res, 404, { ok: false, error: 'unknown note' });
      const rec = this._notifications.list().find((n) => n.id === id);
      return this._json(res, 200, { ok: true, id, readAt: rec ? rec.readAt : null });
    }
    if (req.method === 'POST' && p === '/api/inbox/read-all') {
      if (!this._notifications) return this._json(res, 501, { ok: false, error: 'inbox not available' });
      return this._json(res, 200, { ok: true, marked: this._notifications.markAllRead() });
    }
    if (req.method === 'POST' && p.startsWith('/api/inbox/remove/')) {
      if (!this._notifications) return this._json(res, 501, { ok: false, error: 'inbox not available' });
      const id = decodeSeg(p.slice('/api/inbox/remove/'.length));
      if (id == null) return this._json(res, 400, { ok: false, error: 'bad path' });
      if (!this._notifications.remove(id)) return this._json(res, 404, { ok: false, error: 'unknown note' });
      return this._json(res, 200, { ok: true, id });
    }
    this._json(res, 404, { ok: false, error: 'not found' });
  }

  _page(res) {
    // Read per-request (not cached): the file is small, and dev edits show
    // up on phone reload without an app restart.
    fs.readFile(this._pagePath, (err, buf) => {
      if (err) { this._json(res, 500, { ok: false, error: 'page missing' }); return; }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(buf);
    });
  }

  // SSE headers WITHOUT joining the global events feed. Split out so a
  // per-stream feed (the peer terminal) does not have to add itself to
  // `_clients` and immediately remove itself again, which is what the attach
  // path does and is easy to forget: a stream left in `_clients` receives every
  // global broadcast as if it were an events subscriber.
  _sseRaw(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
  }

  _sse(req, res) {
    this._sseRaw(req, res);
    this._clients.add(res);
    req.on('close', () => this._clients.delete(res));
  }

  _jsonBody(req, res) {
    if (/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return true;
    this._json(res, 415, { ok: false, error: 'Content-Type must be application/json' });
    return false;
  }

  _handleSuiteDesk(req, res, p, url) {
    const desk = this._suiteDesk;
    if (!desk) return this._json(res, 501, { ok: false, error: 'suite desk not available' });
    if (p === '/api/suite-desk/claim') {
      if (req.method !== 'POST') return this._json(res, 404, { ok: false, error: 'not found' });
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        if (msg.v !== SUITE_DESK_V) return this._json(res, 400, { ok: false, error: `unsupported suite desk version (this node speaks ${SUITE_DESK_V})` });
        const origin = String(msg.origin || '');
        if (!NAME_RE.test(origin)) return this._json(res, 400, { ok: false, error: 'bad origin' });
        const out = desk.claim(origin, msg.session);
        if (out.status !== 200) return this._json(res, out.status, { ok: false, error: out.error });
        return this._json(res, 200, { ok: true, v: SUITE_DESK_V, calls: out.calls });
      });
    }
    const m = /^\/api\/suite-desk\/calls\/([^/]+)\/(blob|reply)$/.exec(p);
    if (!m) return this._json(res, 404, { ok: false, error: 'not found' });
    const id = decodeSeg(m[1]);
    if (id == null || !SUITE_CALL_ID_RE.test(id)) return this._json(res, 400, { ok: false, error: 'bad call id' });
    if (req.method === 'GET' && m[2] === 'blob') {
      const out = desk.blob(id, String(url.searchParams.get('claim') || ''));
      if (out.status !== 200) return this._json(res, out.status, { ok: false, error: out.error });
      return this._bytes(res, 200, out.bytes);
    }
    if (req.method === 'POST' && m[2] === 'reply') {
      if (!this._jsonBody(req, res)) return;
      return this._readBody(req, res, (body) => {
        const msg = parseJsonObject(body);
        if (!msg) return this._json(res, 400, { ok: false, error: 'bad JSON' });
        if (msg.v !== SUITE_DESK_V) return this._json(res, 400, { ok: false, error: `unsupported suite desk version (this node speaks ${SUITE_DESK_V})` });
        const out = desk.reply(id, String(msg.claim || ''), { status: msg.status, body: msg.body });
        return this._json(res, out.status, out.status === 200 ? { ok: true } : { ok: false, error: out.error });
      }, SUITE_DESK_REPLY_MAX);
    }
    return this._json(res, 404, { ok: false, error: 'not found' });
  }

  _bytes(res, code, buf) {
    if (res.writableEnded) return;
    res.writeHead(code, { 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
    res.end(buf);
  }

  _readBody(req, res, cb, max = MAX_BODY) {
    const chunks = [];
    let total = 0;
    let over = false;
    req.on('data', (chunk) => {
      if (over) return;
      total += chunk.length;
      if (total > max) {
        over = true;
        this._json(res, 413, { ok: false, error: 'message too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => { if (!over) this._bodyCall(req, res, () => cb(Buffer.concat(chunks).toString('utf8'))); });
  }

  _bodyCall(req, res, fn) {
    try { fn(); } catch (e) {
      let route = '';
      try { route = new URL(req.url, 'http://localhost').pathname; } catch { route = ''; }
      const frame = String((e && e.stack) || '').split('\n').find((l) => /^\s+at .*:\d+:\d+\)?$/.test(l));
      const at = frame ? ` at ${frame.trim().replace(/^at /, '').replace(/^.*\(([^()]*)\)$/, '$1')}` : '';
      if (this._warn) this._warn(`${req.method} ${route}: body handler threw ${e && e.name ? e.name : 'Error'}${at}`);
      if (res.headersSent) { try { res.end(); } catch {} return; }
      this._json(res, 500, { ok: false, error: 'request failed' });
    }
  }

  _json(res, code, obj) {
    if (res.writableEnded) return;
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  }
}

module.exports = {
  RemoteServer, RESOURCES, resolveRemoteBasePath, coerceRemoteBasePath, resolveRemoteBasePathSetting,
  REMOTE_BASE_PATH_ENV, DEFAULT_REMOTE_BASE_PATH, readLogTail, NODE_LOG_MAX_LINES,
  IMPORT_CHUNK_MAX, DM_MAX_BODY, boardAnswer, BOARD_MAX_BYTES, BOARD_RECENT_CLOSED,
};
