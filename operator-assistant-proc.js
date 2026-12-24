'use strict';

const childProcess = require('child_process');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const { groupKill } = require('./stream-seat.js');

const MIN_VERSION = '0.11.3';
const DISALLOWED = 'Read,Write,Edit,Bash,Grep,Glob,WebSearch,WebFetch';
const STDERR_KEEP = 4096;
const INIT_TIMEOUT_MS = 60000;
const TURN_TIMEOUT_MS = 600000;
const PROGRESS_TYPES = Object.freeze(['assistant', 'user']);
const STOP_TIMEOUT_MS = 5000;
const RELAY_LOST_RE = /^\{"error":"upstream error: /;
const REFUSED_STOP = 5;
const REFUSED_TEXT = 'I could not answer this: my tools were refused.';
const USAGE_KEYS = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'];

const refusedCall = (b) => b && b.type === 'tool_result' && b.is_error === true && typeof b.content === 'string' && b.content.startsWith('unknown tool ');
const shortName = (name) => name.split('__').pop();
const correctionText = (fixes) => `[host] ${fixes.map(([bare, full]) => `There is no tool named ${bare}: call it as ${full}.`).join(' ')} Carry on answering the message above.`;

function versionAtLeast(found, min = MIN_VERSION) {
  const a = String(found).split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i];
  }
  return true;
}

function command(bin) {
  return /\.(c|m)?js$/.test(bin) ? [process.execPath, [bin]] : [bin, []];
}

function argvFor({ model, effort, budgetUsd, coreFile, settingsFile, sessionId }) {
  return ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--model', model, '--effort', effort, '--cache-ttl', '1h', '--budget', String(budgetUsd),
    '--disallowedTools', DISALLOWED, '--system-prompt-file', coreFile, '--session-id', sessionId,
    '--settings', settingsFile];
}

function clodentVersion(bin, env, spawnSync = childProcess.spawnSync) {
  const [cmd, pre] = command(bin);
  const r = spawnSync(cmd, [...pre, '--version'], { env, encoding: 'utf8', timeout: 30000 });
  if (r.error) return { error: r.error.code === 'ENOENT' ? `clodent not found: ${bin}` : `clodent --version failed: ${r.error.message}` };
  const m = /(\d+\.\d+\.\d+)/.exec(`${r.stdout || ''}`);
  if (!m) return { error: `clodent --version printed no version: ${bin}` };
  return { version: m[1], ok: versionAtLeast(m[1]) };
}

function createProc({
  bin, env, workDir, coreFile, settingsFile, model, effort, budgetUsd, spawn = childProcess.spawn,
  initTimeoutMs = INIT_TIMEOUT_MS, turnTimeoutMs = TURN_TIMEOUT_MS, stopTimeoutMs = STOP_TIMEOUT_MS,
  expectedTools = [], killGroup = groupKill, randomId = crypto.randomUUID, onProgress = () => {},
}) {
  const sessionId = randomId();
  const wantTools = JSON.stringify([...expectedTools].sort());
  const callable = new Map(expectedTools.map((t) => [shortName(t), t]));
  const callableFor = (bare) => (expectedTools.includes(bare) ? null : callable.get(shortName(bare)) || null);
  let child = null;
  let pending = null;
  let lastTotal = 0;
  let stderr = '';
  let skipped = 0;
  let lastSeen = null;
  const state = { value: 'down', init: null };
  const exitHandlers = [];

  function answeredModel() {
    return (pending && pending.seen && pending.seen.model) || (state.init && state.init.model) || null;
  }

  function settle(fn, arg) {
    const p = pending;
    pending = null;
    if (p) fn === 'resolve' ? p.resolve(arg) : p.reject(arg);
  }

  function onLine(o) {
    if (!pending) return;
    if (pending.kind === 'init' && o.type === 'system' && o.subtype === 'init') {
      const bad = [];
      if (!Array.isArray(o.tools) || JSON.stringify([...o.tools].sort()) !== wantTools) bad.push(`tools ${JSON.stringify(o.tools)}`);
      if (!Array.isArray(o.instruction_files) || o.instruction_files.length) bad.push(`instruction_files ${JSON.stringify(o.instruction_files)}`);
      if (!versionAtLeast(o.clodent_version || '0')) bad.push(`clodent_version ${o.clodent_version}`);
      state.init = { model: o.model, version: o.clodent_version };
      if (bad.length) return settle('reject', new Error(`clodent init refused: ${bad.join('; ')}`));
      state.value = 'up';
      return settle('resolve', state.init);
    }
    if (pending.kind === 'control' && o.type === 'control_response' && o.response && o.response.request_id === pending.id) {
      if (o.response.subtype !== 'success') return settle('reject', new Error(`set_messages failed: ${o.response.error}`));
      return settle('resolve', { count: o.response.response && o.response.response.message_count });
    }
    if (pending.kind === 'turn' && PROGRESS_TYPES.includes(o.type)) onProgress();
    if (pending.kind === 'turn' && o.type === 'user' && o.message && Array.isArray(o.message.content)) {
      const fixes = new Map();
      for (const b of o.message.content) {
        if (!b || b.type !== 'tool_result') continue;
        if (refusedCall(b)) {
          pending.seen.refused += 1;
          pending.seen.run += 1;
          const said = b.content.slice('unknown tool '.length).trim();
          const bare = said.split(':')[0].trim();
          const full = callableFor(bare);
          if (full && !said.includes(`call it as ${full}`)) fixes.set(bare, full);
        } else pending.seen.run = 0;
      }
      if (fixes.size && !pending.corrected && !pending.refusedStop) {
        pending.corrected = true;
        pending.correction = correctionText([...fixes]);
        pending.seen.run = 0;
        interrupt();
        return;
      }
      if (pending.seen.run >= REFUSED_STOP && !pending.refusedStop) {
        pending.refusedStop = true;
        interrupt();
      }
      return;
    }
    if (pending.kind === 'turn' && o.type === 'assistant' && o.message && Array.isArray(o.message.content)) {
      if (typeof o.message.model === 'string' && o.message.model) pending.seen.model = o.message.model;
      const u = o.message.usage;
      if (u && typeof u === 'object') {
        pending.seen.requests += 1;
        for (const k of USAGE_KEYS) pending.seen.usage[k] += Number(u[k]) || 0;
      }
      const said = o.message.content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
      if (said.trim()) pending.said = said;
      return;
    }
    if (pending.kind === 'turn' && o.type === 'result') {
      const prior = pending.prior || { usage: {}, requests: 0 };
      const usage = { ...prior.usage };
      for (const [k, v] of Object.entries(o.usage || {})) usage[k] = typeof v === 'number' ? (usage[k] || 0) + v : v;
      const requests = prior.requests + (o.num_turns || 0);
      if (pending.correction) {
        const correction = pending.correction;
        pending.correction = null;
        if (!o.is_error && !o.stop_reason && child && !pending.refusedStop) {
          pending.prior = { usage, requests };
          pending.said = undefined;
          child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: correction }, turn_context: pending.context })}\n`);
          return;
        }
      }
      const total = Number(o.total_cost_usd) || 0;
      const costUsd = Math.round((total - lastTotal) * 1e6) / 1e6;
      lastTotal = total;
      const refused = !!pending.refusedStop;
      const isError = refused || !!o.is_error;
      const final = typeof o.result === 'string' ? o.result : '';
      const text = refused ? REFUSED_TEXT : !isError && !final.trim() && pending.said ? pending.said : final;
      return settle('resolve', {
        text, isError, ...(refused ? { refused: true } : {}), stopReason: o.stop_reason || null, usage, costUsd, model: answeredModel(),
        ...(Array.isArray(o.unpriced_models) && o.unpriced_models.length ? { unpriced: o.unpriced_models.map(String) } : {}),
        numRequests: requests, ms: Date.now() - pending.t0, budgetStop: isError && text.startsWith('[clodent:budget]'),
        network: isError && !!o.api_error && (o.api_error.type === 'network_error' || (o.api_error.status === 502 && RELAY_LOST_RE.test(final))),
      });
    }
  }

  function start() {
    if (child) return Promise.reject(new Error('already started'));
    const [cmd, pre] = command(bin);
    const args = argvFor({ model, effort, budgetUsd, coreFile, settingsFile, sessionId });
    return new Promise((resolve, reject) => {
      let spawned = null;
      let killOnHostExit = null;
      let initTimer = null;
      const fail = (err) => {
        clearTimeout(initTimer);
        if (killOnHostExit) process.removeListener('exit', killOnHostExit);
        if (spawned) { try { spawned.kill('SIGTERM'); } catch { } }
        reject(err);
      };
      pending = { kind: 'init', resolve: (v) => { clearTimeout(initTimer); resolve(v); }, reject: fail };
      spawned = spawn(cmd, [...pre, ...args], { cwd: workDir, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
      child = spawned;
      killOnHostExit = () => { killGroup(spawned.pid, 'SIGKILL'); };
      process.on('exit', killOnHostExit);
      initTimer = setTimeout(() => settle('reject', new Error(`clodent sent no init within ${initTimeoutMs / 1000} s`)), initTimeoutMs);
      state.value = 'starting';
      const dec = new StringDecoder('utf8');
      let buf = '';
      child.stdout.on('data', (c) => {
        buf += dec.write(c);
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          let o;
          try { o = JSON.parse(line); } catch { skipped += 1; continue; }
          onLine(o);
        }
      });
      child.stderr.on('data', (c) => { stderr = (stderr + c.toString('utf8')).slice(-STDERR_KEEP); });
      child.stdin.on('error', () => {});
      child.on('error', (err) => settle('reject', new Error(`clodent failed to start: ${err.message}`)));
      child.on('exit', (code, signal) => {
        process.removeListener('exit', killOnHostExit);
        state.value = 'down';
        child = null;
        const tail = stderr.split('\n').filter((l) => l.trim()).slice(-3).join(' | ');
        settle('reject', new Error(`exited ${code == null ? signal : code}${tail ? `: ${tail}` : ''}`));
        for (const fn of exitHandlers) fn(code, signal);
      });
    });
  }

  function send(obj, kind, extra = {}) {
    if (!child || state.value !== 'up') return Promise.reject(new Error('clodent is not running'));
    if (pending) return Promise.reject(new Error('busy'));
    const c = child;
    const limitMs = kind === 'turn' ? turnTimeoutMs : initTimeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        state.value = 'down';
        try { c.kill('SIGTERM'); } catch { }
        settle('reject', new Error(`clodent sent no ${kind === 'turn' ? 'result' : 'reply'} within ${limitMs / 1000} s`));
      }, limitMs);
      const done = (fn) => (v) => { clearTimeout(timer); fn(v); };
      pending = { kind, resolve: done(resolve), reject: done(reject), t0: Date.now(), ...extra };
      if (extra.seen) lastSeen = extra.seen;
      c.stdin.write(`${JSON.stringify(obj)}\n`);
    });
  }

  function setMessages(messages) {
    const id = randomId();
    return send({ type: 'control_request', request_id: id, request: { subtype: 'set_messages', messages } }, 'control', { id });
  }

  function turn(text, context) {
    if (typeof context !== 'string' || !context) return Promise.reject(new Error('turn context must be a non-empty string'));
    const seen = { refused: 0, run: 0, requests: 0, usage: Object.fromEntries(USAGE_KEYS.map((k) => [k, 0])) };
    return send({ type: 'user', message: { role: 'user', content: text }, turn_context: context }, 'turn', { seen, context });
  }

  function stop() {
    if (!child) return Promise.resolve();
    const c = child;
    return new Promise((resolve) => {
      const term = setTimeout(() => c.kill('SIGTERM'), stopTimeoutMs);
      const kill = setTimeout(() => c.kill('SIGKILL'), 2 * stopTimeoutMs);
      c.once('exit', () => { clearTimeout(term); clearTimeout(kill); resolve(); });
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

  return {
    start, turn, setMessages, stop, interrupt, kill, sessionId,
    get state() { return state.value; },
    get pid() { return child ? child.pid : null; },
    get init() { return state.init; },
    get skipped() { return skipped; },
    get lastTurn() { return lastSeen ? { refused: lastSeen.refused, numRequests: lastSeen.requests, usage: { ...lastSeen.usage } } : null; },
    onExit: (fn) => exitHandlers.push(fn),
  };
}

module.exports = { createProc, clodentVersion, versionAtLeast, argvFor, MIN_VERSION, PROGRESS_TYPES, REFUSED_STOP, REFUSED_TEXT };
