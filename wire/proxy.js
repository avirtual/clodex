'use strict';

// Tee, don't transform: the client receives the raw upstream bytes, with ONE sanctioned
// exception — wire/spill.js swaps a listed intent's body for a receipt inside an armed
// agent's main-line text_delta events, and forwards the original on any doubt. Parser
// failures degrade to "no turn seen". Client bytes
// first: turn.completed/stream-end fire after the last one; a 'tee-failure' disables ALL.

const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { URL } = require('url');

const { parseAgentPath, inferProvider } = require('./route');
const { SSEFramer, anthropicDelta, openaiDelta, UsageCollector, OpenAIUsageCollector, FileToolCollector, MainToolUseCollector } = require('./sse');
const { Decompressor } = require('./decompress');
const { RoleClassifier, isSubagentRole, isTitleCall, isProbeCall, isClassifierCall, isCompactCall, isBareSideCall, sideCallKind } = require('./role');
const { billing, billingOpenai, Ledger } = require('./billing');
const { SpillTee } = require('./spill');
const { SPILL_CATEGORY_OF } = require('../intent-spill');
const { cutSpillStubs } = require('./spill-cut');
const { answerVoiceSink } = require('./voice-sink');

const SPILL_SHOWN_PRUNE_MS = 7 * 24 * 60 * 60 * 1000;
const SPILL_SHOWN_PERSIST_SLACK_MS = 60 * 1000;
const MAIN_TOOL_USE_MAX = 256;
const MAIN_TOOL_USE_MS = 10 * 60 * 1000;

// Hop-by-hop headers per RFC 7230 §6.1, plus content-length/host which the
// HTTP libs manage themselves. content-encoding stays — the client receives
// raw upstream bytes, still compressed when upstream compresses.
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailers', 'transfer-encoding', 'upgrade', 'host', 'content-length',
]);

const DEFAULT_UPSTREAMS = {
  anthropic: 'https://api.anthropic.com',
  // Default to the ChatGPT backend so codex uses a ChatGPT subscription
  // without a platform API key (see chatgpt-backend mode below). Override
  // with { upstreams: { openai: 'https://api.openai.com' } } when a platform
  // key is available.
  openai: 'https://chatgpt.com/backend-api/codex',
};

const TURN_TEXT_CAP = 4 * 1024 * 1024;
// Thinking gets its own, much smaller bound: turn text is consumed whole (the
// intent scanner reads all of it), but nothing downstream reads more than
// subagent-ring's THINKING_CAP of it. Sharing TURN_TEXT_CAP would let one
// in-flight turn retain 8MB instead of 4MB to no end. Truncating sooner is
// honest — `thinkingTruncated` says so.
const TURN_THINKING_CAP = 256 * 1024;


const codexAuthPath = () => path.join(os.homedir(), '.codex', 'auth.json');

function isChatgptBackend(upstream) {
  return (upstream || '').includes('chatgpt.com/backend-api');
}

// Re-read per request so codex's native OAuth refresh (which rewrites the
// file) is picked up without a restart. Nulls on any error — the request is
// forwarded as-is and upstream rejects it cleanly.
function readCodexAuth() {
  try {
    const data = JSON.parse(fs.readFileSync(codexAuthPath(), 'utf8'));
    const tokens = data.tokens || {};
    return { accessToken: tokens.access_token || null, accountId: tokens.account_id || null };
  } catch {
    return { accessToken: null, accountId: null };
  }
}

function rewriteChatgptRequest(upstreamPath, headers) {
  const { accessToken, accountId } = readCodexAuth();
  if (!accessToken) return upstreamPath;
  if (upstreamPath.startsWith('/v1/')) upstreamPath = upstreamPath.slice(3);
  else if (upstreamPath === '/v1') upstreamPath = '/';
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === 'authorization') delete headers[k];
  }
  headers['authorization'] = `Bearer ${accessToken}`;
  if (accountId) headers['chatgpt-account-id'] = accountId;
  // Mirror what codex CLI sends natively.
  if (!('originator' in headers)) headers['originator'] = 'codex_cli_rs';
  if (!('openai-beta' in headers)) headers['openai-beta'] = 'responses=experimental';
  return upstreamPath;
}

// Baseline: content-type says SSE. Override: the chatgpt backend's
// Responses-API stream says application/json even though the body IS SSE.
function detectSse(contentType, chatgptMode, method, upstreamPath) {
  if ((contentType || '').toLowerCase().includes('text/event-stream')) return true;
  if (chatgptMode && method === 'POST') {
    const p = upstreamPath.replace(/\/+$/, '').replace(/^\/v1(?=\/)/, '');
    if (p === '/responses' || p === '/chat/completions') return true;
  }
  return false;
}

// Claude Code ships session identity in metadata.user_id — currently a
// JSON-encoded string with a session_id field; older builds used
// "..._session_<uuid>". Handle both; null when absent.
function sessionIdFrom(obj) {
  try {
    const uid = (obj.metadata && obj.metadata.user_id) || '';
    if (!uid) return null;
    try {
      const inner = JSON.parse(uid);
      if (inner && typeof inner.session_id === 'string') return inner.session_id;
    } catch { /* not JSON — fall through to regex */ }
    const m = /session[_-]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(uid);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function lastUserPrompt(obj) {
  const msgs = obj && Array.isArray(obj.messages) ? obj.messages : null;
  if (!msgs) return null;
  let last = null;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i] && msgs[i].role === 'user') { last = msgs[i]; break; }
  }
  if (!last) return null;
  let text = null;
  if (typeof last.content === 'string') text = last.content;
  else if (Array.isArray(last.content)) {
    if (last.content[0] && last.content[0].type === 'tool_result') return null;
    const block = last.content.find((b) => b && b.type === 'text' && typeof b.text === 'string' && !b.text.startsWith('<'));
    if (block) text = block.text;
  }
  if (text == null) return null;
  return { len: text.length, head: text.slice(0, 24), tail: text.slice(-24) };
}

function spillFlagsOf(v) {
  if (v === true) return { tickets: true, messages: true, prose: true };
  if (!v || typeof v !== 'object') return { tickets: false, messages: false, prose: false };
  return { tickets: v.tickets === true, messages: v.messages === true, prose: v.prose === true };
}

class WireProxy extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.host = opts.host || '127.0.0.1';
    this.port = opts.port ?? 0;
    this.upstreams = { ...DEFAULT_UPSTREAMS, ...(opts.upstreams || {}) };
    this.requireTokens = !!opts.requireTokens;
    this.warmth = opts.warmth || null;
    this.hold = opts.hold || null;
    this.spillEnabled = typeof opts.spillEnabled === 'function' ? opts.spillEnabled : () => true;
    this.spillCut = typeof opts.spillCut === 'function' ? opts.spillCut : () => process.env.CLODEX_SPILL_CUT !== '0';
    this._tokens = new Map(); // agent name → token
    this._agentSessions = new Map(); // agent name → last main-line sessionId
    this._agentUpstreams = new Map(); // agent name → { provider: baseUrl } overrides
    this._agentSpill = new Map();
    this._agentSpillShown = new Map();
    this.spillShownStore = opts.spillShownStore || null;
    this._onSpillShownError = typeof opts.onSpillShownError === 'function' ? opts.onSpillShownError : () => {};
    this._spillShownRecords = {};
    this._spillShownSavePending = false;
    if (this.spillShownStore) {
      try {
        const loaded = this.spillShownStore.load();
        if (loaded && typeof loaded === 'object') this._spillShownRecords = { ...loaded };
      } catch (e) {
        this._onSpillShownError(e.message);
      }
    }
    this._voiceSinks = new Set();
    this._relays = new Map();
    this._mainToolUses = new Map();
    this.now = typeof opts.now === 'function' ? opts.now : Date.now;
    this._roles = new RoleClassifier();
    this.billing = new Ledger(); // global + per-session running totals
    if (this.hold && typeof this.hold.on === 'function') this.hold.on('pinged', (p) => this._bookPing(p));
    this.stats = {
      startedAt: Date.now(),
      requestsTotal: 0,
      requestsErrored: 0,
      bytesForwarded: 0,
      turnsCompleted: 0,
    };
    this.server = http.createServer((req, res) => this._handle(req, res));
    // SSE responses can idle for minutes between deltas.
    this.server.timeout = 0;
    this.server.requestTimeout = 0;
    this.server.headersTimeout = 60_000;
  }

  listen() {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, () => {
        this.port = this.server.address().port;
        resolve(this.port);
      });
    });
  }

  close() {
    if (this._spillShownSavePending) this._flushSpillShown();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  // The token exists only in the app's memory and the spawned CLI's env —
  // nothing else on the machine can speak for this agent. Registration must
  // happen before the PTY spawns, so the proxy never has an unbound agent.
  registerAgent(name, opts = {}) {
    if (opts.sessionId) this._agentSessions.set(name, opts.sessionId);
    if (opts.upstreams) this._agentUpstreams.set(name, { ...opts.upstreams });
    if (opts.spill) {
      const examples = Number.isInteger(opts.spill.examples) && opts.spill.examples >= 0 ? opts.spill.examples : 2;
      this._agentSpill.set(name, { ...opts.spill, examples });
    }
    else this._agentSpill.delete(name);
    const rec = this._spillShownRecords[name];
    const seed = opts.spillShownSeed;
    const seedFrom = seed && seed.from ? this._agentSpillShown.get(seed.from) : null;
    if (seed && seed.sessionId) {
      this._agentSpillShown.set(name, {
        shown: new Set(seedFrom ? seedFrom.shown : []), sessionId: seed.sessionId, lastAt: this.now(), compacted: false,
      });
    } else this._agentSpillShown.set(name, rec && Array.isArray(rec.shown)
      ? { shown: new Set(rec.shown), sessionId: rec.sessionId ?? null, lastAt: Number(rec.lastAt) || 0, compacted: false }
      : { shown: new Set(), sessionId: null, lastAt: 0, compacted: false });
    if (opts.voiceSink === true) this._voiceSinks.add(name);
    else this._voiceSinks.delete(name);
    if (opts.relay === true) this._relays.set(name, { relay: true, ...(opts.quota === false ? { quota: false } : {}) });
    else this._relays.delete(name);
    if (this.requireTokens) {
      const token = crypto.randomBytes(16).toString('hex');
      this._tokens.set(name, token);
      return `http://${this.host}:${this.port}/agent/${name}/${token}`;
    }
    return `http://${this.host}:${this.port}/agent/${name}`;
  }

  unregisterAgent(name, opts = {}) {
    this._tokens.delete(name);
    this._agentUpstreams.delete(name);
    this._agentSpill.delete(name);
    this._agentSpillShown.delete(name);
    if (!opts.keepSpillShown) this._dropSpillShownRecord(name);
    this._voiceSinks.delete(name);
    this._relays.delete(name);
    this._mainToolUses.delete(name);
    const sid = this._agentSessions.get(name);
    if (sid) this._roles.forgetSession(sid);
    this._agentSessions.delete(name);
  }

  _recordMainToolUse(agent, id) {
    let seen = this._mainToolUses.get(agent);
    if (!seen) { seen = new Map(); this._mainToolUses.set(agent, seen); }
    const now = this.now();
    for (const [k, at] of seen) {
      if (seen.size < MAIN_TOOL_USE_MAX && now - at < MAIN_TOOL_USE_MS) break;
      seen.delete(k);
    }
    seen.set(id, now);
  }

  _closeMainToolUses(agent, messages) {
    const seen = this._mainToolUses.get(agent);
    if (!seen || !seen.size || !Array.isArray(messages) || !messages.length) return;
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'user' || !Array.isArray(last.content)) return;
    for (const b of last.content) {
      if (b && b.type === 'tool_result' && typeof b.tool_use_id === 'string') seen.delete(b.tool_use_id);
    }
  }

  consumeMainToolUse(agent, id) {
    const seen = this._mainToolUses.get(agent);
    if (!seen || typeof id !== 'string' || !seen.has(id)) return false;
    const at = seen.get(id);
    seen.delete(id);
    return this.now() - at < MAIN_TOOL_USE_MS;
  }

  sessionOf(name) {
    return this._agentSessions.get(name) || null;
  }

  spillOf(name) {
    return this._agentSpill.get(name) || null;
  }

  _spillShownFor(agent, obj) {
    let st = this._agentSpillShown.get(agent);
    if (!st) {
      st = { shown: new Set(), sessionId: null, lastAt: 0, compacted: false };
      this._agentSpillShown.set(agent, st);
    }
    const now = this.now();
    const sessionId = sessionIdFrom(obj);
    if (st.compacted || sessionId !== st.sessionId || this._spillShownCold(sessionId)) st.shown = new Set();
    st.compacted = false;
    st.sessionId = sessionId;
    st.lastAt = now;
    return st.shown;
  }

  _spillShownCold(sessionId) {
    if (!this.warmth || !sessionId) return false;
    let q;
    try { q = this.warmth.query({ session: sessionId }); } catch { return false; }
    return !!q && typeof q === 'object' && !q.error && q.warm === false;
  }

  _saveSpillShown() {
    if (!this.spillShownStore || this._spillShownSavePending) return;
    this._spillShownSavePending = true;
    setImmediate(() => {
      if (this._spillShownSavePending) this._flushSpillShown();
    });
  }

  _flushSpillShown() {
    this._spillShownSavePending = false;
    const cutoff = this.now() - SPILL_SHOWN_PRUNE_MS;
    for (const [name, rec] of Object.entries(this._spillShownRecords)) {
      if (!this._agentSpillShown.has(name) && !(rec.lastAt >= cutoff)) delete this._spillShownRecords[name];
    }
    try {
      this.spillShownStore.save(this._spillShownRecords);
    } catch (e) {
      this._onSpillShownError(e.message);
    }
  }

  _persistSpillShown(agent) {
    const st = this._agentSpillShown.get(agent);
    if (!st || !this.spillShownStore) return;
    const prev = this._spillShownRecords[agent];
    const unchanged = prev && prev.sessionId === st.sessionId
      && prev.shown.length === st.shown.size && prev.shown.every((k) => st.shown.has(k))
      && st.lastAt - prev.lastAt <= SPILL_SHOWN_PERSIST_SLACK_MS;
    if (unchanged) return;
    this._spillShownRecords[agent] = { shown: [...st.shown], sessionId: st.sessionId, lastAt: st.lastAt };
    this._saveSpillShown();
  }

  _dropSpillShownRecord(agent) {
    if (!Object.prototype.hasOwnProperty.call(this._spillShownRecords, agent)) return;
    delete this._spillShownRecords[agent];
    this._saveSpillShown();
  }

  // Main-line identity binding: only called for parent/unknown non-side-call
  // turns, so a subagent (shared session_id) or title probe can't rebind.
  _bindSession(agent, sessionId) {
    const prev = this._agentSessions.get(agent);
    if (prev === sessionId) return;
    this._agentSessions.set(agent, sessionId);
    if (prev) this._roles.forgetSession(prev); // /clear rotated the id
    this.emit('session', { agent, sessionId, previous: prev || null });
  }

  _json(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body);
  }

  _handle(req, res) {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/healthz') {
      return this._json(res, 200, { ok: true, ts: Date.now(), component: 'clodeux-wire' });
    }
    if (u.pathname === '/stats') {
      return this._json(res, 200, {
        uptimeSeconds: Math.round((Date.now() - this.stats.startedAt) / 1000),
        ...this.stats,
      });
    }

    this.stats.requestsTotal += 1;

    const parsed = parseAgentPath(u.pathname);
    if (!parsed) {
      return this._json(res, 400, { error: 'path must start with /agent/<name>/...' });
    }
    const agent = parsed.agent;
    let rest = parsed.rest;

    if (this.requireTokens) {
      const want = this._tokens.get(agent);
      const seg = '/' + (want || ' ');
      if (!want || !(rest === seg || rest.startsWith(seg + '/'))) {
        this.stats.requestsErrored += 1;
        return this._json(res, 401, { error: 'bad or missing session token' });
      }
      rest = rest.slice(seg.length) || '/';
    }

    const { provider, upstreamPath } = inferProvider(rest);
    if (this._voiceSinks.has(agent)) {
      const sunk = [];
      req.on('data', (c) => sunk.push(c));
      req.on('end', () => {
        this.emit('voice-sink', { agent, method: req.method, path: upstreamPath });
        answerVoiceSink(res, { method: req.method, upstreamPath, body: sunk.length ? Buffer.concat(sunk) : null });
      });
      req.on('error', () => {});
      return;
    }
    const agentUp = this._agentUpstreams.get(agent);
    const upstreamBase = (agentUp && agentUp[provider]) || this.upstreams[provider];
    const chatgptMode = provider === 'openai' && isChatgptBackend(upstreamBase);

    // chatgpt backend has no platform-style model list; stub codex's
    // startup probe with the shape it expects.
    if (chatgptMode && (upstreamPath === '/v1/models' || upstreamPath === '/v1/models/')) {
      return this._json(res, 200, {
        models: [{ id: 'gpt-5.3-codex', object: 'model', created: Math.floor(Date.now() / 1000), owned_by: 'openai' }],
      });
    }

    const reqId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${agent}-${provider}`;
    this.emit('request', { agent, provider, reqId, method: req.method, path: upstreamPath });

    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = chunks.length ? Buffer.concat(chunks) : null;
      this._forward(req, res, { agent, provider, reqId, upstreamBase, upstreamPath, chatgptMode, body, query: u.search });
    });
    req.on('error', () => { /* client vanished while sending — nothing to do */ });
  }

  _forward(req, res, ctx) {
    const { agent, provider, reqId, upstreamBase, chatgptMode, query } = ctx;
    let body = ctx.body;
    let upstreamPath = ctx.upstreamPath;
    const mark = this._relays.get(agent) || {};
    const relay = mark.relay === true;

    let sessionId = null;
    let role = null;
    let sideCall = false;
    let sideKind = null;
    let requestClass = null;
    let compactCall = false;
    let model = null;
    let bodyObj = null; // held for the warmth stamp at tee close
    // Hoisted out of the parse block: the subagent feed keys on this, and it
    // must reach turn.completed even when classification says nothing useful.
    let agentId = null;
    let prompt = null;
    if (body && !relay && req.method === 'POST') {
      try {
        const obj = JSON.parse(body.toString('utf8'));
        if (provider === 'anthropic') prompt = lastUserPrompt(obj);
        if (provider === 'anthropic' && Array.isArray(obj.messages) && this.spillCut()) {
          let r = null;
          let sticky = 0;
          let shownTouched = false;
          try {
            const cutCfg = this._agentSpill.get(agent);
            const shown = this._spillShownFor(agent, obj);
            shownTouched = true;
            sticky = shown.size;
            r = cutSpillStubs(obj, cutCfg ? { root: cutCfg.root, agent: cutCfg.owner || agent, examples: cutCfg.examples, sticky: shown } : { root: null, agent: null });
            for (const key of r.expanded) shown.add(key);
          } catch (e) {
            this.emit('spill-cut-error', { agent, reqId, error: e.message });
          }
          if (shownTouched) this._persistSpillShown(agent);
          if (r && r.cut) {
            body = Buffer.from(JSON.stringify(obj), 'utf8');
            this.emit('spill-cut', { agent, reqId, ...r, sticky, expanded: r.expanded.length });
          }
        }
        bodyObj = obj;
        sessionId = sessionIdFrom(obj);
        if (typeof obj.model === 'string') model = obj.model;
        if (provider === 'anthropic') {
          // Coerced to null unless it is a non-empty string: consumers key on
          // `agentId || role`, and a truthy non-string (a duplicate header Node
          // chose to surface as an array) would satisfy the `||` and then fail a
          // type check downstream, dropping the turn instead of falling back to
          // the role.
          const rawAgentId = req.headers['x-claude-code-agent-id'];
          agentId = typeof rawAgentId === 'string' && rawAgentId ? rawAgentId : null;
          if (rawAgentId === undefined) this._closeMainToolUses(agent, obj.messages);
          const rawRequestClass = req.headers['x-claude-code-request-class'];
          requestClass = typeof rawRequestClass === 'string' && rawRequestClass ? rawRequestClass : null;
          sideCall = requestClass === 'auxiliary' || isTitleCall(obj) || isProbeCall(obj) || isClassifierCall(obj) || isBareSideCall(obj);
          if (sideCall) sideKind = sideCallKind(obj) || (requestClass === 'auxiliary' ? 'auxiliary' : null);
          compactCall = isCompactCall(obj) || requestClass === 'compaction';
          role = this._roles.classify(obj, sessionId, agentId, requestClass);
          if (!sideCall && !isSubagentRole(role)) {
            this._roles.noteMainFingerprint(sessionId, obj);
            if (sessionId) this._bindSession(agent, sessionId);
          }
        }
      } catch { /* not JSON — nothing to observe */ }
    }

    // count_tokens is excluded: it bills but never emits turn.completed, so
    // started/completed stay 1:1 and an in-flight counter can't leak.
    const isMessages = upstreamPath.replace(/\/+$/, '').endsWith('/v1/messages');
    if (provider === 'anthropic' && !relay && req.method === 'POST' && isMessages) {
      this.emit('turn.started', { agent, provider, reqId, sessionId, role, sideCall, ...(sideKind ? { sideKind } : {}), ...(requestClass ? { requestClass } : {}), model });
    }

    const spillCfg = this._agentSpill.get(agent) || null;
    const spillBase = !!spillCfg && provider === 'anthropic' && req.method === 'POST'
      && isMessages && !sideCall && !compactCall && !isSubagentRole(role);
    const spillFlags = spillBase ? spillFlagsOf(this.spillEnabled()) : spillFlagsOf(false);
    const spillEligible = spillBase && (spillFlags.tickets || spillFlags.messages || spillFlags.prose);
    const spillVerbs = spillEligible
      ? (spillCfg.verbs || []).filter((k) => spillFlags[SPILL_CATEGORY_OF[k]] === true)
      : [];
    let proseSpill = false;
    if (spillEligible && spillFlags.prose && typeof spillCfg.turnInjected === 'function') {
      try { proseSpill = spillCfg.turnInjected() === true; } catch { proseSpill = false; }
    }

    const fwdHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!HOP_BY_HOP.has(k.toLowerCase())) fwdHeaders[k] = v;
    }
    if (spillEligible) fwdHeaders['accept-encoding'] = 'identity';
    if (chatgptMode) {
      upstreamPath = rewriteChatgptRequest(upstreamPath, fwdHeaders);
    }

    let upstreamUrl;
    try {
      upstreamUrl = new URL(upstreamBase.replace(/\/+$/, '') + upstreamPath + (query || ''));
      if (upstreamUrl.protocol !== 'http:' && upstreamUrl.protocol !== 'https:') {
        throw new Error(`unsupported protocol ${upstreamUrl.protocol}`);
      }
    } catch (e) {
      this.stats.requestsErrored += 1;
      this.emit('proxy-error', { agent, reqId, error: `bad upstream url: ${e.message}`, ...mark });
      return this._json(res, 502, { error: `bad upstream url: ${e.message}` });
    }

    // Main line only: a subagent, title side-call or quota probe shares the
    // session_id but is transient — caching one as the replayable request
    // would keep a finished subagent warm or pin a one-token probe as body.
    if (this.hold && provider === 'anthropic' && req.method === 'POST'
        && bodyObj && sessionId && !sideCall && !isSubagentRole(role)
        && ctx.upstreamPath.replace(/\/+$/, '').endsWith('/v1/messages')) {
      try {
        this.hold.noteRequest(sessionId, bodyObj, fwdHeaders, upstreamUrl.href);
      } catch { /* keep-warm cache is observer-grade — never the client path */ }
    }

    const lib = upstreamUrl.protocol === 'https:' ? https : http;
    const upReq = lib.request(upstreamUrl, { method: req.method, headers: fwdHeaders }, (upRes) => {
      const respHeaders = {};
      for (const [k, v] of Object.entries(upRes.headers)) {
        if (!HOP_BY_HOP.has(k.toLowerCase())) respHeaders[k] = v;
      }
      const sse = detectSse(upRes.headers['content-type'], chatgptMode, req.method, ctx.upstreamPath);
      // `headers` carries the whole hop-by-hop-filtered response map, which is
      // where the `anthropic-ratelimit-unified-*` plan quota rides (wire/quota.js
      // is the reader). Emitted before the tee is built so a tee failure cannot
      // cost us the reading.
      // `provider` is load-bearing, not decoration: this wire forwards codex
      // too, and a subscriber that reads a 429 off an openai response has no
      // header to tell the providers apart — see the quota subscriber's gate.
      this.emit('response', { agent, provider, reqId, status: upRes.statusCode, sse, headers: respHeaders, ...mark });

      // On the first tee throw the tee is dropped for this stream; stream-end
      // must still pair with stream-start so activity state can't wedge.
      let tee = null;
      let streamEnded = !sse; // stream-start/-end pair exists only for SSE
      const teeFail = (e) => {
        tee = null;
        this.emit('tee-failure', { agent, reqId, error: (e && e.message) || String(e) });
        if (!streamEnded) { streamEnded = true; this.emit('stream-end', { agent, reqId }); }
      };
      if (sse && !relay) {
        this.emit('stream-start', { agent, reqId });
        const onEnd = (ev) => {
          if (ev.reqId !== reqId) return;
          streamEnded = true;
          this.removeListener('stream-end', onEnd);
        };
        this.on('stream-end', onEnd);
        try {
          tee = this._buildTee(
            { agent, provider, reqId, sessionId, role, sideCall, compactCall, model, bodyObj, agentId, requestClass, prompt,
              mainThread: req.headers['x-claude-code-agent-id'] === undefined,
              requestId: upRes.headers['request-id'] || null,
              status: upRes.statusCode },
            upRes.headers['content-encoding']);
        } catch (e) { teeFail(e); }
      } else if (!relay && provider === 'anthropic' && req.method === 'POST') {
        const base = ctx.upstreamPath.replace(/\/+$/, '');
        const isCount = base.endsWith('/count_tokens');
        if (isCount || base.endsWith('/v1/messages')) {
          try {
            tee = this._buildJsonTee(
              { agent, provider, reqId, sessionId, role, sideCall, model, agentId, requestClass, prompt,
                requestId: upRes.headers['request-id'] || null,
                status: upRes.statusCode },
              upRes.headers['content-encoding'], isCount);
          } catch (e) { teeFail(e); }
        }
      }

      let spill = null;
      if (spillEligible) {
        const enc = (upRes.headers['content-encoding'] || '').toLowerCase().trim();
        if (sse && upRes.statusCode === 200 && (enc === '' || enc === 'identity')) {
          spill = new SpillTee({
            agent,
            ...spillCfg,
            verbs: spillVerbs,
            proseSpill,
            onSpill: (i) => this.emit('spill', { agent, reqId, ...i }),
            onBail: (i) => this.emit('spill-bail', { agent, reqId, ...i }),
            onMimic: (i) => this.emit('spill-mimic', { agent, reqId, ...i }),
          });
        } else {
          this.emit('spill-skip', {
            agent,
            reqId,
            reason: !sse ? 'not-sse' : upRes.statusCode !== 200 ? 'status' : 'encoding',
          });
        }
      }

      res.writeHead(upRes.statusCode, respHeaders);
      upRes.on('data', (chunk) => {
        // Client first — the tee must never delay client-bound bytes.
        let out = chunk;
        if (spill) {
          try { out = spill.feed(chunk); } catch (e) {
            spill = null;
            out = chunk;
            this.emit('spill-bail', { agent, reqId, reason: 'error', error: e.message });
          }
        }
        if (out.length) {
          res.write(out);
          this.stats.bytesForwarded += out.length;
        }
        if (tee) { try { tee.feed(chunk); } catch (e) { teeFail(e); } }
      });
      upRes.on('end', () => {
        let tail = null;
        if (spill) {
          try { tail = spill.close(); } catch (e) {
            tail = null;
            this.emit('spill-bail', { agent, reqId, reason: 'error', error: e.message });
          }
        }
        if (tail && tail.length) {
          res.write(tail);
          this.stats.bytesForwarded += tail.length;
        }
        res.end();
        if (tee) { try { tee.close(); } catch (e) { teeFail(e); } }
      });
      upRes.on('error', (e) => {
        this.stats.requestsErrored += 1;
        this.emit('proxy-error', { agent, reqId, error: `upstream read: ${e.message}`, ...mark });
        res.destroy();
        if (tee) { try { tee.close(); } catch (err) { teeFail(err); } }
      });
      // Some premature-termination paths emit only 'close' (no 'end', no
      // 'error'). Without this backstop the client response would hang
      // open forever — the one unbounded failure mode.
      upRes.on('close', () => {
        if (!res.writableEnded) {
          this.emit('proxy-error', { agent, reqId, error: 'upstream closed mid-stream', ...mark });
          res.destroy();
          if (tee) { try { tee.close(); } catch (e) { teeFail(e); } }
        }
      });
      res.on('close', () => {
        if (!res.writableEnded) {
          upRes.destroy();
          if (tee) { try { tee.close(); } catch (e) { teeFail(e); } }
        }
      });
    });

    upReq.on('error', (e) => {
      this.stats.requestsErrored += 1;
      this.emit('proxy-error', { agent, reqId, error: `upstream connect: ${e.message}`, ...mark });
      if (!res.headersSent) this._json(res, 502, { error: `upstream error: ${e.message}` });
      else res.destroy();
    });

    req.on('aborted', () => upReq.destroy());
    if (body) upReq.end(body);
    else upReq.end();
  }

  _bookPing({ session, model, usage }) {
    const bill = billing('messages', {
      modelResolved: model, usageFinal: usage, usageStart: usage, partial: !usage,
    });
    this.billing.accumulate(bill, session, null);
    this.emit('ping.billed', { sessionId: session, billing: bill, sessionTotals: { ...this.billing.session(session) } });
  }

  // Emission order on close: 'usage' → 'turn.completed' → 'stream-end', all
  // strictly after the client's final byte.
  _buildTee(turnCtx, contentEncoding) {
    const { agent, provider, reqId, sessionId, role, sideCall, compactCall, model, bodyObj, agentId, requestClass, prompt, requestId, status, mainThread } = turnCtx;
    const usage = provider === 'anthropic' ? new UsageCollector() : new OpenAIUsageCollector();
    const extract = provider === 'anthropic' ? anthropicDelta : openaiDelta;
    const ftools = provider === 'anthropic' ? new FileToolCollector() : null;
    const mainUses = provider === 'anthropic' && mainThread === true
      ? new MainToolUseCollector((id) => this._recordMainToolUse(agent, id))
      : null;
    let text = '';
    let truncated = false;
    let newBlock = false;
    // Its own accumulator, never appended to `text`. `text` is what reaches the
    // intent scanner (session-manager.js), so folding thinking in would let an
    // agent REASONING about `[agent:dm ...]` fire it for real. Same cap: a
    // thinking block is unbounded on the wire exactly as text is.
    let thinking = '';
    let thinkingTruncated = false;
    // First guard level: zlib delivers on its own ticks, so an exception
    // in the framer/extractor path can't be caught by the forwarding
    // handlers — it must be contained here or it takes down the process.
    let dead = false;
    const fail = (e) => {
      if (dead) return;
      dead = true;
      this.emit('tee-failure', { agent, reqId, error: (e && e.message) || String(e) });
    };
    const framer = new SSEFramer((event, data) => {
      try {
        if (usage) usage.onEvent(event, data);
        if (ftools) ftools.onEvent(event, data);
        if (mainUses) mainUses.onEvent(event, data);
        const d = extract(event, data);
        if (event === 'content_block_start') newBlock = true;
        if (d && d.s) {
          if (d.kind === 'thinking') {
            if (!thinkingTruncated) {
              if (thinking.length + d.s.length > TURN_THINKING_CAP) thinkingTruncated = true;
              else thinking += d.s;
            }
          } else if (!truncated) {
            const s = newBlock && text && !text.endsWith('\n') ? `\n${d.s}` : d.s;
            newBlock = false;
            if (text.length + s.length > TURN_TEXT_CAP) truncated = true;
            else text += s;
          }
        }
      } catch (e) { fail(e); }
    });
    const decomp = new Decompressor(contentEncoding, (d) => {
      if (dead) return;
      try { framer.feed(d); } catch (e) { fail(e); }
    });
    let closed = false;
    return {
      feed: (chunk) => { if (!dead) decomp.feed(chunk); },
      close: () => {
        if (closed) return;
        closed = true;
        decomp.end(() => {
          try {
            let usageRecord = null;
            let bill = null;
            let stop = null;
            if (!dead) {
              if (provider === 'anthropic') {
                usageRecord = usage.record;
                // proxylab finalizes EVERY messages response — an error
                // stream with no usage still bills (all-null tokens, $0)
                // and counts a request, so totals never under-count.
                bill = billing('messages', {
                  modelResolved: usage.resolvedModel || model,
                  usageFinal: usage.usageFinal,
                  usageStart: usage.usageStart,
                  partial: status === 200 && usage.stopReason == null,
                });
                stop = {
                  stop_reason: usage.stopReason,
                  stop_details: usage.stopDetails,
                  request_id: requestId,
                  is_turn: !sideCall && (role === 'parent' || role === 'unknown')
                    && usage.stopReason != null && usage.stopReason !== 'tool_use',
                };
              } else {
                const rec = usage.meta;
                usageRecord = rec.usage;
                if (usageRecord || text) {
                  bill = billingOpenai(rec.resolved_model || model, rec.usage);
                  // a completed response WITH text ends a turn; tool-loop
                  // hops come back text-less (reasoning + calls only).
                  stop = { stop_reason: rec.status, request_id: requestId,
                    is_turn: rec.status === 'completed' && !!text };
                }
              }
            }
            if (usageRecord) this.emit('usage', { agent, reqId, usage: usageRecord });
            // A quietly-dead decompressor saw an unknown truncation; an empty
            // receipt synthesized from that would be a confident lie.
            if (!dead && ((provider === 'anthropic' && !decomp.dead) || text || usageRecord)) {
              this.stats.turnsCompleted += 1;
              let sessionTotals = null;
              if (bill) {
                const sessionKey = sessionId || `agent:${agent}`;
                this.billing.accumulate(bill, sessionKey, stop);
                sessionTotals = { ...this.billing.session(sessionKey) };
              }
              // Stamp from message_start's cache fields ONLY — the merged
              // record can flip a 0→nonzero across iterations. The session
              // HEAD must advance on main-line turns only: a subagent shares
              // the session_id and its 5m-TTL prefix would flip the badge.
              let warmthRec = null;
              if (this.warmth && provider === 'anthropic' && bodyObj) {
                const us = usage.usageStart || {};
                warmthRec = this.warmth.record(bodyObj, {
                  cache_creation_input_tokens: us.cache_creation_input_tokens,
                  cache_read_input_tokens: us.cache_read_input_tokens,
                }, (!sideCall && !isSubagentRole(role)) ? sessionId : null);
              }
              if (compactCall === true) {
                const shownState = this._agentSpillShown.get(agent);
                if (shownState) shownState.compacted = true;
                this._dropSpillShownRecord(agent);
              }
              this.emit('turn.completed', {
                agent, provider, reqId, sessionId, role, sideCall, ...(requestClass ? { requestClass } : {}), compact: compactCall === true, text,
                usage: usageRecord, truncated, model, status, billing: bill,
                stop, sessionTotals, warmth: warmthRec, prompt,
                files: ftools ? ftools.files : [],
                reads: ftools ? ftools.reads : [],
                // Subagent feed inputs. `agentId` is the x-claude-code-agent-id
                // header verbatim (the key proxylab/meta.py buckets on, so the
                // wire-fed feed and wirescope's chips address the same
                // instance).
                //
                // `toolUses` is [{ name, arg }] and comes from FileToolCollector,
                // NOT from UsageCollector.toolUses (names only, still fed for
                // usage.meta). Sourcing it here is what keeps input_json_delta —
                // the highest-volume event on the stream — parsed by exactly one
                // collector on the thread forwarding the client's bytes.
                agentId: agentId || null,
                toolUses: ftools ? ftools.calls : [],
                // Empty means the turn carried no thinking (thinking off, or a
                // provider that streams none) — emitted as null so a consumer
                // renders nothing rather than an empty reasoning row. Strip
                // level does NOT affect this: wirescope's strips rewrite the
                // REQUEST body's prior turns, so the current turn's response
                // still streams thinking_delta at every level.
                thinking: thinking || null,
                thinkingTruncated,
              });
            } else if (decomp.dead && !dead) {
              fail(new Error('decompressor died; receipt withheld'));
            }
          } catch (e) { fail(e); }
          this.emit('stream-end', { agent, reqId });
        });
      },
    };
  }

  _buildJsonTee(turnCtx, contentEncoding, isCount) {
    const { agent, provider, reqId, sessionId, role, sideCall, model, agentId, requestClass, prompt, requestId, status } = turnCtx;
    const chunks = [];
    let size = 0;
    let dead = false;
    const fail = (e) => {
      if (dead) return;
      dead = true;
      this.emit('tee-failure', { agent, reqId, error: (e && e.message) || String(e) });
    };
    const decomp = new Decompressor(contentEncoding, (d) => {
      if (dead || size > TURN_TEXT_CAP) return;
      chunks.push(d);
      size += d.length;
    });
    let closed = false;
    return {
      feed: (chunk) => { if (!dead) decomp.feed(chunk); },
      close: () => {
        if (closed) return;
        closed = true;
        decomp.end(() => {
          if (decomp.dead && !dead) fail(new Error('decompressor died; receipt withheld'));
          if (dead || decomp.dead) return; // no receipt off a truncated view
          try {
            let parsed = null;
            try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not JSON */ }
            const sessionKey = sessionId || `agent:${agent}`;
            if (isCount) {
              const bill = billing('count_tokens', {
                modelResolved: model,
                countTokens: (parsed && typeof parsed === 'object') ? parsed : {},
              });
              this.billing.accumulate(bill, sessionKey, null);
            } else {
              const used = (parsed && parsed.usage) || null;
              const bill = billing('messages', {
                modelResolved: (parsed && parsed.model) || model,
                usageFinal: used,
                usageStart: used,
                partial: status === 200 && !used,
              });
              const stop = { stop_reason: null, stop_details: null,
                request_id: requestId, is_turn: false };
              this.billing.accumulate(bill, sessionKey, stop);
              this.stats.turnsCompleted += 1;
              this.emit('turn.completed', {
                agent, provider, reqId, sessionId, role, sideCall, ...(requestClass ? { requestClass } : {}), text: '',
                usage: null, truncated: false, model, status, billing: bill,
                stop, sessionTotals: { ...this.billing.session(sessionKey) },
                warmth: null, prompt, files: [], reads: [],
                agentId: agentId || null, toolUses: [],
                thinking: null, thinkingTruncated: false,
              });
            }
          } catch (e) { fail(e); }
        });
      },
    };
  }
}

module.exports = { WireProxy, detectSse, lastUserPrompt };


if (require.main === module) {
  const proxy = new WireProxy({ port: Number(process.argv[2]) || 9777 });
  for (const ev of ['request', 'response', 'stream-start', 'stream-end', 'turn.completed', 'session', 'usage', 'proxy-error', 'tee-failure', 'spill', 'spill-bail', 'spill-skip', 'spill-mimic', 'spill-cut', 'spill-cut-skip', 'spill-cut-error']) {
    proxy.on(ev, (payload) => console.log(`[${ev}]`, JSON.stringify(payload)));
  }
  proxy.listen().then((port) => {
    console.log(`clodeux wire on http://127.0.0.1:${port}`);
    console.log(`route shape: /agent/<name>/v1/messages (anthropic) · /agent/<name>/openai/... (explicit)`);
  });
}
