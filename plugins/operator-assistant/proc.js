'use strict';

const childProcess = require('child_process');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');

const MIN_VERSION = '0.11.0';
const DISALLOWED = 'Read,Write,Edit,Bash,Grep,Glob,WebSearch,WebFetch';
const STDERR_KEEP = 4096;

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

function createProc({ bin, env, workDir, coreFile, settingsFile, model, effort, budgetUsd, spawn = childProcess.spawn }) {
  const sessionId = crypto.randomUUID();
  let child = null;
  let pending = null;
  let lastTotal = 0;
  let stderr = '';
  let skipped = 0;
  const state = { value: 'down', init: null };
  const exitHandlers = [];

  function settle(fn, arg) {
    const p = pending;
    pending = null;
    if (p) fn === 'resolve' ? p.resolve(arg) : p.reject(arg);
  }

  function onLine(o) {
    if (!pending) return;
    if (pending.kind === 'init' && o.type === 'system' && o.subtype === 'init') {
      const bad = [];
      if (!Array.isArray(o.tools) || o.tools.length) bad.push(`tools ${JSON.stringify(o.tools)}`);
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
    if (pending.kind === 'turn' && o.type === 'result') {
      const total = Number(o.total_cost_usd) || 0;
      const costUsd = Math.round((total - lastTotal) * 1e6) / 1e6;
      lastTotal = total;
      const text = typeof o.result === 'string' ? o.result : '';
      const isError = !!o.is_error;
      return settle('resolve', {
        text, isError, stopReason: o.stop_reason || null, usage: o.usage || {}, costUsd,
        numRequests: o.num_turns || 0, ms: Date.now() - pending.t0, budgetStop: isError && text.startsWith('[clodent:budget]'),
      });
    }
  }

  function start() {
    if (child) return Promise.reject(new Error('already started'));
    const [cmd, pre] = command(bin);
    const args = argvFor({ model, effort, budgetUsd, coreFile, settingsFile, sessionId });
    return new Promise((resolve, reject) => {
      pending = { kind: 'init', resolve, reject };
      const spawned = spawn(cmd, [...pre, ...args], { cwd: workDir, env, stdio: ['pipe', 'pipe', 'pipe'] });
      child = spawned;
      const killOnHostExit = () => { try { spawned.kill('SIGKILL'); } catch { } };
      process.on('exit', killOnHostExit);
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
    return new Promise((resolve, reject) => {
      pending = { kind, resolve, reject, t0: Date.now(), ...extra };
      child.stdin.write(`${JSON.stringify(obj)}\n`);
    });
  }

  function setMessages(messages) {
    const id = crypto.randomUUID();
    return send({ type: 'control_request', request_id: id, request: { subtype: 'set_messages', messages } }, 'control', { id });
  }

  function turn(text, context) {
    if (typeof context !== 'string' || !context) return Promise.reject(new Error('turn context must be a non-empty string'));
    return send({ type: 'user', message: { role: 'user', content: text }, turn_context: context }, 'turn');
  }

  function stop() {
    if (!child) return Promise.resolve();
    const c = child;
    return new Promise((resolve) => {
      const timer = setTimeout(() => c.kill('SIGTERM'), 5000);
      c.once('exit', () => { clearTimeout(timer); resolve(); });
      c.stdin.end();
    });
  }

  return {
    start, turn, setMessages, stop, sessionId,
    get state() { return state.value; },
    get skipped() { return skipped; },
    onExit: (fn) => exitHandlers.push(fn),
  };
}

module.exports = { createProc, clodentVersion, versionAtLeast, argvFor, MIN_VERSION };
