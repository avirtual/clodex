'use strict';

const childProcess = require('child_process');
const nodeFs = require('fs');
const nodePath = require('path');

const { createProc, clodentVersion, MIN_VERSION } = require('./operator-assistant-proc.js');
const streamSeat = require('./stream-seat.js');
const { localDay } = require('./operator-assistant-ledger.js');

const BUDGET_FUSE_USD = 50;
const TURN_TIMEOUT_MS = 180000;
const INTERRUPT_WAIT_MS = 3000;
const WORKER_IDLE_MS = 600000;
const SETTINGS = { statusLine: { type: 'command', command: 'true' } };
const ENV_KEEP = ['PATH', 'HOME', 'TMPDIR', 'LANG'];

function coded(message, code, extra = {}) {
  const err = new Error(message);
  err.code = code;
  return Object.assign(err, extra);
}

function createApiBackend({ fs, path, home, accountDir, bin, spawnSync }) {
  const clodentHome = path.join(home, 'clodent-home');
  const settingsFile = path.join(home, 'replay-settings.json');

  function preflight({ env: kept }) {
    let isDir = false;
    try { isDir = fs.statSync(accountDir).isDirectory(); } catch { }
    if (!isDir) return { needs: 'account', message: `account dir not found: ${accountDir}` };
    const settings = path.join(accountDir, 'settings.json');
    let key = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(settings, 'utf8'));
      key = parsed && parsed.env && parsed.env.ANTHROPIC_API_KEY;
    } catch { }
    if (typeof key !== 'string' || !key) return { needs: 'key', message: `${settings} has no env.ANTHROPIC_API_KEY` };
    const v = clodentVersion(bin, { ...pick(kept), CLODENT_HOME: clodentHome }, spawnSync);
    if (v.error) return { needs: 'clodent', message: v.error };
    if (!v.ok) return { needs: 'clodent-version', message: `clodent ${v.version} at ${bin} is too old: the assistant needs ${MIN_VERSION} or newer.`, version: v.version };
    return { secret: key, version: v.version };
  }

  function env({ kept, chan, route, pre }) {
    return { ...pick(kept), ...(chan.env || {}), CLODENT_HOME: clodentHome, ANTHROPIC_API_KEY: pre.secret, ...(route ? { ANTHROPIC_BASE_URL: route } : {}) };
  }

  function files() {
    fs.mkdirSync(clodentHome, { recursive: true, mode: 0o700 });
    fs.writeFileSync(settingsFile, `${JSON.stringify(SETTINGS)}\n`, { mode: 0o600 });
    return { settingsFile };
  }

  return { name: 'api', prespawn: false, routed: true, gated: false, preflight, env, files, createProc };
}

function createSupervisor({
  fs = nodeFs, path = nodePath, spawn = childProcess.spawn, spawnSync = childProcess.spawnSync,
  home, accountDir, bin, model, effort, coreFile,
  isAlive = streamSeat.isAlive, kernelStartTime = streamSeat.kernelStartTime, groupKill = streamSeat.groupKill,
  now = () => new Date(), log = () => {},
  procs = ['desk'], channelEnv = null, budgetFuseUsd = BUDGET_FUSE_USD, env: baseEnv = process.env, hostPid = process.pid,
  idleMs = { worker: WORKER_IDLE_MS }, turnTimeoutMs = TURN_TIMEOUT_MS, interruptWaitMs = INTERRUPT_WAIT_MS,
  killGraceMs = streamSeat.KILL_GRACE_MS, setTimer = setTimeout, clearTimer = clearTimeout, procOptions = {},
  proxyBase = null, backend = createApiBackend({ fs, path, home, accountDir, bin, spawnSync }),
}) {
  const file = path.join(home, 'proc.json');
  const workDir = path.join(home, 'work');
  const live = {};
  const routes = new WeakMap();
  let secret = null;
  const redact = (s) => (secret ? String(s).split(secret).join('[key]') : String(s));
  const say = (entry) => log(JSON.parse(redact(JSON.stringify(entry))));

  function readRows() {
    try {
      const o = JSON.parse(fs.readFileSync(file, 'utf8'));
      return o && typeof o === 'object' ? o : {};
    } catch {
      return {};
    }
  }

  function writeRows() {
    if (!Object.keys(live).length) {
      try { fs.unlinkSync(file); } catch { }
      return;
    }
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ ...live, hostPid })}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  function reapOrphan() {
    const out = [];
    for (const [name, row] of Object.entries(readRows())) {
      if (name === 'hostPid' || !row || typeof row !== 'object') continue;
      if (live[name] && live[name].pid === row.pid) continue;
      const pid = Number.isInteger(row.pid) && row.pid > 0 ? row.pid : null;
      const same = pid !== null && row.startTime != null && isAlive(pid) && kernelStartTime(pid) === row.startTime;
      if (same) groupKill(pid, 'SIGTERM');
      const entry = { proc: name, pid, action: same ? 'killed' : 'dropped' };
      out.push(entry);
      say({ kind: 'reap', ...entry });
    }
    writeRows();
    return out;
  }

  let spawns = 0;

  function makeHandle(name, { coreFile: promptFile = coreFile, workDir: procDir = workDir, route: routeName = `assistant-${name}`, idleMs: idle = idleMs && idleMs[name], model: procModel = model } = {}) {
    let proc = null;
    let incarnation = null;
    let procDay = null;
    let procBudget = null;
    let wantBudget = budgetFuseUsd;
    let version = null;
    let needs = null;
    let ensuring = null;
    let inflight = null;
    let busy = 0;
    let abortReason = null;
    let idleTimer = null;
    let aborting = null;
    let disposed = false;
    let restarting = false;
    let lastMessages = null;
    let wantModel = procModel;
    let runModel = null;
    let faulted = null;
    let opened = null;

    function clearIdle() {
      if (idleTimer) clearTimer(idleTimer);
      idleTimer = null;
    }

    function scheduleIdle() {
      clearIdle();
      const ms = idle;
      if (!ms || !proc || inflight || busy) return;
      const p = proc;
      idleTimer = setTimer(() => {
        idleTimer = null;
        if (proc !== p || inflight || busy) return;
        say({ kind: 'idle-stop', proc: name, pid: p.pid });
        stopProc(p);
      }, ms);
    }

    function stopProc(p) {
      if (proc === p) { proc = null; incarnation = null; }
      clearIdle();
      return p.stop();
    }

    function killHard(p) {
      if (proc === p) { proc = null; incarnation = null; }
      clearIdle();
      if (!p.pid) return;
      p.kill('SIGTERM');
      const k = setTimer(() => p.kill('SIGKILL'), killGraceMs);
      if (k && k.unref) k.unref();
      p.onExit(() => clearTimer(k));
    }

    function refused(fault, message, pid) {
      faulted = fault;
      backend.refuse({ fault, message, version });
      say({ kind: 'refused', proc: name, pid, fault, message });
      return coded(message, 'needs', { needs: fault });
    }

    function noteResult(p, result) {
      if (!result.fault) {
        if (!result.isError) faulted = null;
        return;
      }
      if (result.fault === 'login') faulted = result.fault;
      say({ kind: 'fault', proc: name, pid: p.pid, fault: result.fault, raw: result.raw });
    }

    function standBy(result) {
      if (!backend.prespawn || disposed || ensuring) return;
      if (result.fault) {
        if (proc && proc.state === 'down') stopProc(proc);
        return;
      }
      ensure({ budgetUsd: wantBudget }).catch((err) => say({ kind: 'standby-failed', proc: name, message: String(err && err.message ? err.message : err) }));
    }

    function toolsOpen(inc = incarnation) {
      return !backend.gated || (!!inc && inc === incarnation && inc === opened && !!proc && proc.state === 'up');
    }

    async function spawnProc(day, budgetUsd) {
      if (disposed) throw coded(`${name} is disposed`, 'disposed');
      const pre = backend.preflight({ env: baseEnv });
      needs = pre.needs || null;
      if (pre.version) version = pre.version;
      if (pre.needs) throw coded(pre.message, 'needs', { needs: pre.needs });
      secret = pre.secret;
      reapOrphan();
      for (const d of [home, procDir]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
      const given = backend.files({ home, procDir });
      spawns += 1;
      const minted = `${hostPid}.${spawns}`;
      const chan = (channelEnv && await channelEnv(name, minted)) || {};
      if (disposed) throw coded(`${name} is disposed`, 'disposed');
      let base = null;
      if (proxyBase && backend.routed) { try { base = await proxyBase(); } catch { base = null; } }
      if (disposed) throw coded(`${name} is disposed`, 'disposed');
      const route = typeof base === 'string' && base ? `${base}/agent/${routeName}/anthropic` : null;
      const childEnv = backend.env({ kept: baseEnv, chan, route, pre });
      const spawnModel = wantModel;
      const next = backend.createProc({
        bin, env: childEnv, workDir: procDir, coreFile: promptFile, ...given, model: spawnModel, effort, budgetUsd, spawn,
        expectedTools: chan.tools || [], killGroup: groupKill, ...procOptions,
      });
      const started = next.start();
      const pid = next.pid;
      if (pid) {
        live[name] = { pid, startTime: kernelStartTime(pid) };
        writeRows();
      }
      next.onExit((code, signal) => {
        if (live[name] && live[name].pid === pid) {
          delete live[name];
          writeRows();
        }
        if (proc === next) { proc = null; incarnation = null; }
        say({ kind: 'exit', proc: name, pid, code, signal });
      });
      proc = next;
      incarnation = minted;
      runModel = spawnModel;
      procDay = day;
      procBudget = budgetUsd;
      try {
        const init = await started;
        if (init && init.version) version = init.version;
      } catch (err) {
        if (proc === next) { proc = null; incarnation = null; }
        const message = redact(err && err.message ? err.message : err);
        if (err && err.fault) throw refused(err.fault, message, pid);
        throw coded(message, 'spawn');
      }
      opened = minted;
      say({ kind: 'spawn', proc: name, pid, version, day, budgetUsd });
      if (route) routes.set(next, route);
      say(route ? { kind: 'route', proc: name, via: 'wirescope', route } : { kind: 'route', proc: name, via: 'direct' });
      scheduleIdle();
    }

    function ensure({ day = localDay(now()), budgetUsd = budgetFuseUsd } = {}) {
      wantBudget = budgetUsd;
      if (ensuring) return ensuring;
      ensuring = (async () => {
        if (proc && (procDay !== day || procBudget !== budgetUsd || proc.state === 'down' || runModel !== wantModel)) {
          if (inflight || busy) throw coded(`${name} is busy`, 'busy');
          await stopProc(proc);
        }
        if (!proc) await spawnProc(day, budgetUsd);
        return status();
      })().finally(() => { ensuring = null; });
      return ensuring;
    }

    async function up(dayCheck) {
      if (ensuring) await ensuring;
      if (dayCheck || !proc || proc.state === 'down') await ensure({ budgetUsd: wantBudget });
      if (!proc) throw coded(`${name} is not running`, 'spawn');
      return proc;
    }

    async function setMessages(messages) {
      const p = await up(true);
      busy += 1;
      clearIdle();
      try {
        const r = await p.setMessages(messages);
        lastMessages = messages;
        return r;
      } catch (err) {
        throw coded(redact(err && err.message ? err.message : err), 'set-messages');
      } finally {
        busy -= 1;
        scheduleIdle();
      }
    }

    function abortedError() {
      if (abortReason === 'timeout') return coded(`${name} turn ran past its time limit`, 'timeout');
      if (abortReason === 'disposed') return coded(`${name} was disposed during the turn`, 'disposed');
      return coded(`${name} turn aborted`, 'aborted');
    }

    async function turn(text, context, { timeoutMs = turnTimeoutMs, retry = null, rebind = null } = {}) {
      const p = await up(false);
      const turnModel = runModel;
      const first = await runTurn(p, text, context, timeoutMs);
      if (!(first.network && routes.has(p))) {
        standBy(first);
        return first;
      }
      restarting = true;
      let p2;
      try {
        const again = !!(retry && retry());
        say({ kind: 'route', proc: name, via: 'restart', retried: again });
        await stopProc(p);
        if (!again) return { ...first, text: `${name} lost its connection to wirescope mid-turn; not retried, since the turn made a call that may have acted` };
        if (abortReason) throw abortedError();
        wantModel = turnModel;
        p2 = await up(false);
        if (abortReason) throw abortedError();
        if (rebind) rebind(incarnation);
        clearIdle();
        try {
          if (lastMessages) await p2.setMessages(lastMessages);
        } catch (err) {
          throw coded(redact(err && err.message ? err.message : err), 'set-messages');
        }
        if (abortReason) throw abortedError();
      } finally {
        restarting = false;
        scheduleIdle();
      }
      const second = await runTurn(p2, text, context, timeoutMs);
      return { ...second, costUsd: Math.round((first.costUsd + second.costUsd) * 1e6) / 1e6, numRequests: first.numRequests + second.numRequests };
    }

    async function runTurn(p, text, context, timeoutMs) {
      if (inflight) throw coded(`${name} is busy`, 'busy');
      abortReason = null;
      aborting = null;
      clearIdle();
      const run = p.turn(text, context);
      inflight = { proc: p, settled: run.then(() => {}, () => {}) };
      const timer = setTimer(() => { abortWith('timeout'); }, timeoutMs);
      let result;
      try {
        result = await run;
      } catch (err) {
        const message = redact(err && err.message ? err.message : err);
        if (err && err.fault) throw refused(err.fault, message, p.pid);
        if (!abortReason) throw coded(message, 'turn-failed');
      } finally {
        clearTimer(timer);
        inflight = null;
        scheduleIdle();
      }
      if (abortReason) {
        if (aborting) await aborting;
        throw Object.assign(abortedError(), { partial: p.lastTurn || null }, result ? { result } : {});
      }
      noteResult(p, result);
      if (result.budgetStop) {
        say({ kind: 'budget-stop', proc: name, pid: p.pid });
        await stopProc(p);
      }
      return result;
    }

    function abortWith(reason) {
      const f = inflight;
      if (!f && restarting && !abortReason) {
        abortReason = reason;
        say({ kind: 'abort', proc: name, reason, pid: proc ? proc.pid : null });
        return Promise.resolve(true);
      }
      if (!f || abortReason) return Promise.resolve(false);
      abortReason = reason;
      const p = f.proc;
      p.interrupt();
      say({ kind: 'abort', proc: name, reason, pid: p.pid });
      aborting = (async () => {
        let t = null;
        await Promise.race([f.settled, new Promise((r) => { t = setTimer(r, interruptWaitMs); })]);
        clearTimer(t);
        killHard(p);
        return true;
      })();
      return aborting;
    }

    function status() {
      let state = backend.prespawn && ensuring ? 'starting' : 'down';
      if (proc && proc.state === 'starting') state = 'starting';
      else if (proc && proc.state === 'up') state = inflight || busy ? 'busy' : 'idle';
      return { proc: state, needs: needs || faulted, version, pid: proc ? proc.pid : null };
    }

    function dispose() {
      disposed = true;
      clearIdle();
      const p = proc;
      proc = null;
      incarnation = null;
      if (!p) return;
      if (inflight && !abortReason) abortReason = 'disposed';
      p.kill('SIGTERM');
    }

    async function stop() {
      if (backend.prespawn && ensuring && !inflight && !busy) await ensuring.catch(() => {});
      if (inflight || busy || ensuring || restarting) return false;
      if (proc) await stopProc(proc);
      return true;
    }

    function useModel(m) {
      if (typeof m === 'string' && m) wantModel = m;
    }

    return { ensure, setMessages, turn, abort: () => abortWith('aborted'), status, dispose, stop, incarnation: () => incarnation, toolsOpen, useModel, model: () => (proc ? runModel : wantModel) };
  }

  const handles = {};
  for (const name of procs) handles[name] = makeHandle(name);
  const members = new Map();

  function member(name, opts) {
    if (procs.includes(name)) throw new Error(`${name} is a fixed process`);
    if (!members.has(name)) members.set(name, makeHandle(name, opts));
    return members.get(name);
  }

  function status() {
    const out = {};
    for (const name of procs) out[name] = handles[name].status();
    return out;
  }

  function memberStatus() {
    const out = {};
    for (const [name, h] of members) out[name] = h.status();
    return out;
  }

  function dispose() {
    for (const name of procs) handles[name].dispose();
    for (const h of members.values()) h.dispose();
  }

  return { procs: handles, status, reapOrphan, dispose, member, members: memberStatus, handle: (name) => handles[name] || members.get(name) || null };
}

function pick(env) {
  const out = {};
  for (const k of ENV_KEEP) if (env[k] !== undefined) out[k] = env[k];
  return out;
}

module.exports = { createSupervisor, createApiBackend, BUDGET_FUSE_USD, TURN_TIMEOUT_MS, INTERRUPT_WAIT_MS, WORKER_IDLE_MS };
