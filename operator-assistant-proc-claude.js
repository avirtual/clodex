'use strict';

const childProcess = require('child_process');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const { groupKill } = require('./stream-seat.js');
const { versionAtLeast, PROGRESS_TYPES } = require('./operator-assistant-proc.js');

const MIN_VERSION = '2.1.355';
const SERVER = 'clodex';
const TURN_BUDGET_USD = 5;
const STDERR_KEEP = 4096;
const INIT_TIMEOUT_MS = 60000;
const TURN_TIMEOUT_MS = 600000;
const STOP_TIMEOUT_MS = 5000;
const USAGE_KEYS = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'];
const ENV_KEEP = ['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG'];
const CHANNEL_KEYS = ['CLODEX_INTENT_SOCK', 'CLODEX_INTENT_CRED'];
const FIXED_ENV = Object.freeze({
  CLAUDE_SECURESTORAGE_CONFIG_DIR: '',
  CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
  CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1',
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  CLAUDE_CODE_DISABLE_ENVIRONMENT_INFO: '1',
  CLAUDE_CODE_DISABLE_CURRENT_DATE: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
  ENABLE_PROMPT_CACHING_1H: '1',
  ENABLE_TOOL_SEARCH: 'false',
  MCP_TOOL_TIMEOUT: '510000',
  MCP_TIMEOUT: '30000',
});
const KEY_NAME_RE = /API_KEY|AUTH_TOKEN|OAUTH_TOKEN|^ANTHROPIC_/;
const QUIET_LINE = Object.freeze({ type: 'user', message: { role: 'user', content: [] }, shouldQuery: false });
const RELAY_LOST_RE = /^API Error: 502 \{"error":"upstream error: /;
const LOGIN_TEXT = 'The Assistant needs a Claude login: run `claude` in a terminal and sign in, then send your message again.';
const BUSY_TEXT = 'Claude is busy; try again in a minute.';
const CACHE_MARK = Object.freeze({ type: 'ephemeral', ttl: '1h' });
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const REASON_MAX = 200;
const HISTORY_HEAD = '[host] The earlier exchanges of this conversation, oldest first. Each one sits between marker lines that carry this value';
const CONTEXT_HEAD = '[host] Context for this turn only:';

function command(bin) {
  return /\.(c|m)?js$/.test(bin) ? [process.execPath, [bin]] : [bin, []];
}

function argvFor({ model, effort, coreFile, mcpConfig = null, expectedTools = [], partial = false }) {
  const tools = expectedTools.length > 0;
  return ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--model', model, '--effort', effort, '--tools', '', '--strict-mcp-config',
    ...(tools ? ['--mcp-config', mcpConfig, '--allowedTools', expectedTools.join(',')] : []),
    '--permission-prompts', 'none', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
    '--system-prompt-file', coreFile, '--max-budget-usd', String(TURN_BUDGET_USD),
    ...(partial ? ['--include-partial-messages'] : [])];
}

function envFor({ base, configDir, channel = {} }) {
  const out = {};
  for (const k of ENV_KEEP) if (base[k] !== undefined) out[k] = base[k];
  Object.assign(out, FIXED_ENV, { CLAUDE_CONFIG_DIR: configDir });
  for (const k of CHANNEL_KEYS) if (channel[k] !== undefined) out[k] = channel[k];
  return out;
}

function keyNames(env) {
  return Object.keys(env).filter((k) => KEY_NAME_RE.test(k));
}

function mcpConfigDoc({ interpreter = process.execPath, bridge = require.resolve('./cli/bin/clodex-mcp.js') } = {}) {
  return { mcpServers: { [SERVER]: { command: interpreter, args: [bridge], env: { ELECTRON_RUN_AS_NODE: '1' } } } };
}

function claudeVersion(bin, env, spawnSync = childProcess.spawnSync) {
  const [cmd, pre] = command(bin);
  const r = spawnSync(cmd, [...pre, '--version'], { env, encoding: 'utf8', timeout: 30000 });
  if (r.error) return { error: r.error.code === 'ENOENT' ? `claude not found: ${bin}` : `claude --version failed: ${r.error.message}` };
  const m = /(\d+\.\d+\.\d+)/.exec(`${r.stdout || ''}`);
  if (!m) return { error: `claude --version printed no version: ${bin}` };
  return { version: m[1], ok: versionAtLeast(m[1], MIN_VERSION) };
}

function turnContent({ messages, context, text, marker }) {
  const plain = (t) => t.split(marker).join('[marker]');
  const blocks = [];
  if (messages.length) blocks.push(`${HISTORY_HEAD}: ${marker}`);
  for (let i = 0; i < messages.length; i += 2) {
    const n = i / 2 + 1;
    blocks.push(`<<${marker} exchange ${n}: message>>\n${plain(messages[i].content)}\n<<${marker} exchange ${n}: your answer>>\n${plain(messages[i + 1].content)}\n<<${marker} end of exchange ${n}>>`);
  }
  const last = blocks.length - 1;
  blocks.push(`${CONTEXT_HEAD}\n${plain(context)}`, plain(text));
  return blocks.map((t, i) => ({ type: 'text', text: t, ...(i === last ? { cache_control: CACHE_MARK } : {}) }));
}

function checkPairs(messages) {
  if (!Array.isArray(messages) || messages.length % 2) return false;
  return messages.every((m, i) => m && m.role === (i % 2 ? 'assistant' : 'user') && typeof m.content === 'string');
}

const BUILTIN_AGENTS = ['claude', 'Explore', 'general-purpose', 'Plan', 'statusline-setup'];

function initMisses(o, expectedTools) {
  const contained = [];
  const listed = Array.isArray(o.tools) ? o.tools : null;
  if (!listed) contained.push('no tool list');
  else {
    const extra = listed.filter((t) => !expectedTools.includes(t));
    const absent = expectedTools.filter((t) => !listed.includes(t));
    if (extra.length) contained.push(`unexpected tools: ${extra.join(', ')}`);
    if (absent.length) contained.push(`missing tools: ${absent.join(', ')}`);
    if (!extra.length && !absent.length && listed.length !== expectedTools.length) contained.push('a tool is listed twice');
  }
  const want = expectedTools.length ? [`${SERVER}:connected`] : [];
  const servers = Array.isArray(o.mcp_servers) ? o.mcp_servers.map((s) => `${s && s.name}:${s && s.status}`) : null;
  if (JSON.stringify(servers) !== JSON.stringify(want)) contained.push(`tool servers: ${servers ? servers.join(', ') || 'none' : 'not listed'}`);
  for (const k of ['slash_commands', 'skills']) if (o[k] !== undefined && !(Array.isArray(o[k]) && !o[k].length)) contained.push(`${k} is not empty`);
  if (o.agents !== undefined && !(Array.isArray(o.agents) && o.agents.every((a) => BUILTIN_AGENTS.includes(a)))) contained.push('unexpected agents');
  if (o.plugins !== undefined && !(Array.isArray(o.plugins) && o.plugins.every((p) => p && p.path === 'builtin'))) contained.push('a plugin that is not built in');
  if (o.apiKeySource !== 'none') return { fault: 'key-source', misses: [`key source: ${String(o.apiKeySource).slice(0, 40)}`, ...contained] };
  return contained.length ? { fault: 'containment', misses: contained } : null;
}

function resetText(at, nowMs) {
  if (!Number.isFinite(at)) return '';
  const d = new Date(at * 1000);
  const day = d.toDateString() === new Date(nowMs).toDateString() ? '' : `on ${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} `;
  return ` It resets ${day}at ${d.toTimeString().slice(0, 5)}.`;
}

function refusalText({ fault, misses }) {
  return fault === 'key-source'
    ? `The Assistant refused to run, because the Claude CLI would not use your Claude plan (${misses.join('; ')}).`
    : `The Assistant refused to run, because the Claude CLI started with a tool setup it does not allow (${misses.join('; ')}).`;
}

function errorText(raw) {
  const line = raw.split('\n').map((l) => l.trim()).find(Boolean) || '';
  const reason = line.slice(0, REASON_MAX).replace(/[.\s]+$/, '');
  return reason ? `The Claude CLI could not answer: ${reason}.` : 'The Claude CLI could not answer and gave no reason.';
}

function classify({ raw, status = null }, { errorCode = '', plan = null }, nowMs) {
  if ((plan && plan.status === 'rejected' && plan.rateLimitType && plan.isUsingOverage !== true) || /^You've hit your/.test(raw)) {
    const type = plan && plan.rateLimitType;
    const name = type === 'five_hour' ? '5-hour ' : /^seven_day/.test(String(type)) ? 'weekly ' : '';
    const at = plan ? plan.resetsAt : null;
    return { fault: 'limit', text: `Your Claude plan's ${name}limit is reached.${resetText(at, nowMs)}`, ...(Number.isFinite(at) ? { resetsAt: at } : {}) };
  }
  if (errorCode === 'authentication_failed' || status === 401 || /Failed to authenticate|OAuth session expired|Not logged in/i.test(raw)) return { fault: 'login', text: LOGIN_TEXT };
  if (/There's an issue with the selected model/.test(raw)) return { fault: 'model', text: raw };
  if (status === 429 || status === 529 || ['server_error', 'overloaded', 'rate_limit'].includes(errorCode) || /API Error: (529|Server is temporarily limiting)/.test(raw)) return { fault: 'transient', text: BUSY_TEXT };
  return { fault: 'error', text: errorText(raw) };
}

function createProc({
  bin, env, workDir, coreFile, mcpConfig, model, effort, spawn = childProcess.spawn,
  initTimeoutMs = INIT_TIMEOUT_MS, turnTimeoutMs = TURN_TIMEOUT_MS, stopTimeoutMs = STOP_TIMEOUT_MS,
  expectedTools = [], killGroup = groupKill, randomId = crypto.randomUUID, partial = false, onEvent = null, onProgress = () => {}, now = Date.now,
}) {
  let child = null;
  let pending = null;
  let history = null;
  let marker = null;
  let spent = false;
  let stderr = '';
  let skipped = 0;
  let lastSeen = null;
  const state = { value: 'down', init: null };
  const exitHandlers = [];

  function settle(fn, arg) {
    const p = pending;
    pending = null;
    if (!p) return;
    clearTimeout(p.timer);
    p[fn](arg);
  }

  function refuse(miss) {
    state.value = 'down';
    spent = true;
    if (child) killGroup(child.pid, 'SIGKILL');
    settle('reject', Object.assign(new Error(refusalText(miss)), { fault: miss.fault, misses: miss.misses }));
  }

  function onInit(o) {
    const miss = initMisses(o, expectedTools);
    if (miss) return refuse(miss);
    state.init = { model: o.model, version: o.claude_code_version };
  }

  function onAssistant(o) {
    const seen = pending.seen;
    if (typeof o.error === 'string') seen.errorCode = o.error;
    const m = o.message;
    if (!m || !Array.isArray(m.content)) return;
    if (typeof m.model === 'string' && m.model && m.model !== '<synthetic>') seen.model = m.model;
    if (m.usage && typeof m.usage === 'object') seen.byMessage.set(m.id, m.usage);
    const said = m.content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
    if (said.trim()) seen.said = said;
  }

  function onResult(o) {
    const { seen, t0 } = pending;
    state.value = 'down';
    const isError = !!o.is_error || o.subtype !== 'success';
    const raw = typeof o.result === 'string' ? o.result : Array.isArray(o.errors) ? o.errors.join('; ') : '';
    const fault = isError ? classify({ raw, status: o.api_error_status }, seen, now()) : null;
    const text = fault ? fault.text : !isError && !raw.trim() && seen.said ? seen.said : raw;
    settle('resolve', {
      text, isError, stopReason: o.stop_reason || null, usage: o.usage || {}, costUsd: Number.isFinite(o.total_cost_usd) ? o.total_cost_usd : 0, costBasis: 'list',
      model: seen.model || (state.init && state.init.model) || null, numRequests: seen.byMessage.size, ms: now() - t0,
      budgetStop: o.subtype === 'error_max_budget_usd', network: isError && (o.api_error === 'connection_failed' || (o.api_error_status === 502 && RELAY_LOST_RE.test(raw))), plan: seen.plan,
      ...(fault ? { fault: fault.fault, raw } : {}), ...(fault && fault.resetsAt ? { resetsAt: fault.resetsAt } : {}),
    });
  }

  function onLine(o) {
    if (onEvent) onEvent(o);
    if (o.type === 'system' && o.subtype === 'init') return onInit(o);
    if (!pending) return undefined;
    if (pending.kind === 'init') {
      if (o.type !== 'result') return undefined;
      if (!state.init) return refuse({ fault: 'containment', misses: ['no tool list'] });
      state.value = 'up';
      return settle('resolve', state.init);
    }
    if (PROGRESS_TYPES.includes(o.type) || (o.type === 'system' && o.subtype === 'api_retry')) onProgress();
    if (o.type === 'rate_limit_event' && o.rate_limit_info) pending.seen.plan = o.rate_limit_info;
    else if (o.type === 'assistant') onAssistant(o);
    else if (o.type === 'result') onResult(o);
    return undefined;
  }

  function wait(kind, limitMs, extra = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        state.value = 'down';
        kill('SIGKILL');
        settle('reject', new Error(`The Claude CLI sent no ${kind === 'turn' ? 'result' : 'tool list'} within ${limitMs / 1000} s.`));
      }, limitMs);
      pending = { kind, resolve, reject, timer, ...extra };
    });
  }

  function start() {
    if (child || spent) return Promise.reject(new Error('already started'));
    const [cmd, pre] = command(bin);
    const started = wait('init', initTimeoutMs);
    state.value = 'starting';
    let c;
    try {
      c = spawn(cmd, [...pre, ...argvFor({ model, effort, coreFile, mcpConfig, expectedTools, partial })], { cwd: workDir, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    } catch (err) {
      state.value = 'down';
      spent = true;
      settle('reject', new Error(`The Claude CLI failed to start: ${err.message}.`));
      return started;
    }
    child = c;
    const killOnHostExit = () => { killGroup(c.pid, 'SIGKILL'); };
    process.on('exit', killOnHostExit);
    const dec = new StringDecoder('utf8');
    let buf = '';
    c.stdout.on('data', (d) => {
      buf += dec.write(d);
      for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
        const text = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!text.trim()) continue;
        let o;
        try { o = JSON.parse(text); } catch { skipped += 1; continue; }
        if (o && typeof o === 'object') onLine(o);
      }
    });
    c.stderr.on('data', (d) => { stderr = (stderr + d.toString('utf8')).slice(-STDERR_KEEP); });
    c.stdin.on('error', () => {});
    c.on('error', (err) => {
      process.removeListener('exit', killOnHostExit);
      state.value = 'down';
      settle('reject', new Error(`The Claude CLI failed to start: ${err.message}.`));
    });
    c.on('exit', (code, signal) => {
      process.removeListener('exit', killOnHostExit);
      state.value = 'down';
      child = null;
      spent = true;
      const tail = stderr.split('\n').filter((l) => l.trim()).slice(-3).join(' | ');
      settle('reject', new Error(`The Claude CLI ended before it answered (${code == null ? signal : `exit ${code}`})${tail ? `: ${tail}` : '.'}`));
      for (const fn of exitHandlers) fn(code, signal);
    });
    c.stdin.write(`${JSON.stringify(QUIET_LINE)}\n`);
    return started;
  }

  function setMessages(messages, opts) {
    if (state.value !== 'up' || spent) return Promise.reject(new Error('the Claude CLI is not running'));
    if (!checkPairs(messages)) return Promise.reject(new Error('messages must be user and assistant pairs of text'));
    history = messages.map(({ role, content }) => ({ role, content }));
    marker = (opts && opts.marker) || randomId();
    return Promise.resolve({ count: history.length });
  }

  function turn(text, context) {
    if (typeof context !== 'string' || !context) return Promise.reject(new Error('turn context must be a non-empty string'));
    if (typeof text !== 'string' || !text) return Promise.reject(new Error('turn text must be a non-empty string'));
    if (pending) return Promise.reject(new Error('busy'));
    if (spent) return Promise.reject(new Error('this process has already answered its turn'));
    if (!child || state.value !== 'up') return Promise.reject(new Error('the Claude CLI is not running'));
    if (!history) return Promise.reject(new Error('setMessages comes before the turn'));
    spent = true;
    lastSeen = { byMessage: new Map(), model: null, said: '', plan: null, errorCode: null };
    const done = wait('turn', turnTimeoutMs, { seen: lastSeen, t0: now() });
    const content = turnContent({ messages: history, context, text, marker });
    child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
    return done;
  }

  function stop() {
    if (!child) return Promise.resolve();
    const c = child;
    return new Promise((resolve) => {
      const term = setTimeout(() => killGroup(c.pid, 'SIGTERM'), stopTimeoutMs);
      const hard = setTimeout(() => killGroup(c.pid, 'SIGKILL'), 2 * stopTimeoutMs);
      c.once('exit', () => { clearTimeout(term); clearTimeout(hard); resolve(); });
      c.stdin.end();
    });
  }

  function interrupt() {
    if (!child) return false;
    child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: randomId(), request: { subtype: 'interrupt' } })}\n`);
    return true;
  }

  function kill(sig = 'SIGTERM') {
    return child ? killGroup(child.pid, sig) : false;
  }

  function lastTurn() {
    if (!lastSeen) return null;
    const usage = Object.fromEntries(USAGE_KEYS.map((k) => [k, 0]));
    for (const u of lastSeen.byMessage.values()) for (const k of USAGE_KEYS) usage[k] += Number(u[k]) || 0;
    return { refused: 0, numRequests: lastSeen.byMessage.size, usage, ...(lastSeen.plan ? { plan: lastSeen.plan } : {}) };
  }

  return {
    start, turn, setMessages, stop, interrupt, kill,
    get state() { return state.value; },
    get pid() { return child ? child.pid : null; },
    get init() { return state.init; },
    get skipped() { return skipped; },
    get lastTurn() { return lastTurn(); },
    onExit: (fn) => exitHandlers.push(fn),
  };
}

module.exports = { createProc, argvFor, envFor, keyNames, mcpConfigDoc, claudeVersion, turnContent, initMisses, classify, QUIET_LINE, MIN_VERSION, TURN_BUDGET_USD, LOGIN_TEXT, BUSY_TEXT };
