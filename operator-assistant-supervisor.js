'use strict';

const childProcess = require('child_process');
const nodeFs = require('fs');
const nodePath = require('path');

const { createApiBackend } = require('./operator-assistant-backend-api.js');
const streamSeat = require('./stream-seat.js');
const { localDay } = require('./operator-assistant-ledger.js');
const { INTENT_SOCKET_TIMEOUT_MS } = require('./intent-socket.js');
const { EXTEND_MS } = require('./operator-assistant-tools.js');

const BUDGET_FUSE_USD = 50;
const TURN_TIMEOUT_MS = 180000;
const TURN_CEILING_MS = Math.max(...Object.values(EXTEND_MS)) + 2 * TURN_TIMEOUT_MS;
const INTERRUPT_WAIT_MS = 3000;
const WORKER_IDLE_MS = 600000;
const ROUTE_LOST_MS = 3000;
const ROUTE_LOST_TEXT = 'I could not answer this: the connection to wirescope was lost, so I stopped. Anything I had already done stays done. Send your message again to go on.';
const LEAD_WAIT = 'a lead\'s reply';
const WAIT_NAMES = Object.freeze({ consult: 'another project\'s answer', message_lead: LEAD_WAIT, request_status: LEAD_WAIT });

const minutes = (ms) => `${Math.round(ms / 6000) / 10} minutes`;

function createTurnClock({ stallMs, ceilingMs, setTimer, clearTimer, onStop }) {
  const open = new Set();
  let stall = null;
  let over = false;

  function end() {
    over = true;
    clearTimer(stall);
    clearTimer(ceiling);
    for (const g of open) clearTimer(g.timer);
    open.clear();
  }

  function stop(limit, reason) {
    end();
    onStop({ limit, reason });
  }

  function arm(late = null) {
    if (over || open.size) return;
    clearTimer(stall);
    stall = setTimer(() => (late
      ? stop('wait', `the wait for ${late} ran past its limit and nothing came back for ${minutes(stallMs)} after it, so it was stopped.`)
      : stop('stall', `nothing came back for ${minutes(stallMs)}, so it was stopped.`)), stallMs);
  }

  function grant(tool, ms) {
    const g = { timer: null };
    let closed = false;
    const drop = (late) => {
      clearTimer(g.timer);
      if (open.delete(g)) arm(late);
    };
    const extend = (limitMs) => {
      if (over || closed) return;
      open.add(g);
      clearTimer(stall);
      clearTimer(g.timer);
      g.timer = setTimer(() => drop(WAIT_NAMES[tool] || 'a tool call'), limitMs);
    };
    extend(ms);
    return { extend, close: () => { closed = true; drop(null); } };
  }

  const ceiling = setTimer(() => stop('ceiling', `it took ${minutes(ceilingMs)}, the longest one answer may take, so it was stopped.`), ceilingMs);
  arm();
  return { progress: () => arm(), grant, end };
}

function coded(message, code, extra = {}) {
  const err = new Error(message);
  err.code = code;
  return Object.assign(err, extra);
}

function createSupervisor({
  fs = nodeFs, path = nodePath, spawn = childProcess.spawn, spawnSync = childProcess.spawnSync,
  home, accountDir, bin, model, effort, coreFile,
  isAlive = streamSeat.isAlive, kernelStartTime = streamSeat.kernelStartTime, groupKill = streamSeat.groupKill,
  now = () => new Date(), log = () => {},
  procs = ['desk'], channelEnv = null, budgetFuseUsd = BUDGET_FUSE_USD, env: baseEnv = process.env, hostPid = process.pid,
  idleMs = { worker: WORKER_IDLE_MS }, turnTimeoutMs = TURN_TIMEOUT_MS, turnCeilingMs = TURN_CEILING_MS, interruptWaitMs = INTERRUPT_WAIT_MS, routeLostMs = ROUTE_LOST_MS,
  killGraceMs = streamSeat.KILL_GRACE_MS, setTimer = setTimeout, clearTimer = clearTimeout, procOptions = {},
  proxyBase = null, openRelay = null, backend = createApiBackend({ fs, path, home, accountDir, bin, spawnSync }),
}) {
  const file = path.join(home, 'proc.json');
  const workDir = path.join(home, 'work');
  const live = {};
  let over = false;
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

  function dropRow(name, pid) {
    const { hostPid: host, ...rows } = readRows();
    if (!rows[name] || rows[name].pid !== pid) return;
    delete rows[name];
    if (!Object.keys(rows).length) {
      try { fs.unlinkSync(file); } catch { }
      return;
    }
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ ...rows, hostPid: host })}\n`, { mode: 0o600 });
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
    let clock = null;
    let limited = null;
    let idleTimer = null;
    let aborting = null;
    let disposed = over;
    let restarting = false;
    let lastMessages = null;
    let lastOpts;
    let wantModel = procModel;
    let runModel = null;
    let faulted = null;
    let opened = null;
    let loss = null;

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

    function noteResult(p, result, since) {
      if (backend.health) backend.health.noteTurn(result, since);
      if (!result.fault) {
        if (!result.isError) faulted = null;
        return;
      }
      if (result.fault === 'login') faulted = result.fault;
      say({ kind: 'fault', proc: name, pid: p.pid, fault: result.fault, raw: result.raw });
    }

    function standBy(result) {
      if (!backend.prespawn || disposed || ensuring) return;
      if (result.fault && result.fault !== 'error') {
        if (proc && proc.state === 'down') stopProc(proc);
        return;
      }
      ensure({ budgetUsd: wantBudget }).catch((err) => say({ kind: 'standby-failed', proc: name, message: String(err && err.message ? err.message : err) }));
    }

    function toolsOpen(inc = incarnation) {
      return !backend.gated || (!!inc && inc === incarnation && inc === opened && !!proc && proc.state === 'up');
    }

    async function liveBase() {
      try {
        const base = await proxyBase();
        return typeof base === 'string' && base ? base : null;
      } catch {
        return null;
      }
    }

    function dropLoss() {
      if (loss) clearTimer(loss.timer);
      loss = null;
    }

    function routeFailed(inc, base) {
      if (loss || !inflight || inc !== incarnation) return;
      const mine = { timer: null };
      loss = mine;
      mine.timer = setTimer(async () => {
        const answers = (await liveBase()) === base;
        if (loss !== mine) return;
        loss = null;
        if (!answers) await abortWith('route-lost');
      }, routeLostMs);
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
      const given = backend.files({ home, procDir, coreFile: promptFile });
      spawns += 1;
      const minted = `${hostPid}.${spawns}`;
      const chan = (channelEnv && await channelEnv(name, minted)) || {};
      if (disposed) throw coded(`${name} is disposed`, 'disposed');
      let base = null;
      if (proxyBase && backend.routed) base = await liveBase();
      if (disposed) throw coded(`${name} is disposed`, 'disposed');
      const route = base ? `${base}/agent/${routeName}/anthropic` : null;
      let relay = null;
      if (route && backend.relayed && openRelay) { try { relay = await openRelay(route, { quota: backend.quota !== false, onLost: () => routeFailed(minted, base) }); } catch { relay = null; } }
      const closeRelay = () => { if (relay) relay.release(); };
      if (disposed) {
        closeRelay();
        throw coded(`${name} is disposed`, 'disposed');
      }
      let childEnv;
      try {
        childEnv = backend.env({ kept: baseEnv, chan, route: relay ? relay.url : route, pre });
      } catch (err) {
        closeRelay();
        if (err && err.fault) throw refused(err.fault, err.message, null);
        throw err;
      }
      const spawnModel = wantModel;
      const next = backend.createProc({
        bin, env: childEnv, workDir: procDir, coreFile: promptFile, ...given, model: spawnModel, effort, budgetUsd, spawn,
        expectedTools: chan.tools || [], killGroup: groupKill, turnTimeoutMs: turnCeilingMs + interruptWaitMs + killGraceMs,
        onProgress: () => { if (clock && inflight && inflight.proc === next) clock.progress(); }, ...procOptions,
      });
      const started = next.start();
      const pid = next.pid;
      if (pid) {
        live[name] = { pid, startTime: kernelStartTime(pid) };
        writeRows();
      }
      next.onExit((code, signal) => {
        closeRelay();
        if (live[name] && live[name].pid === pid) {
          delete live[name];
          if (over) dropRow(name, pid);
          else writeRows();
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
        closeRelay();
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

    async function setMessages(messages, opts) {
      const p = await up(true);
      busy += 1;
      clearIdle();
      try {
        const r = await p.setMessages(messages, opts);
        lastMessages = messages;
        lastOpts = opts;
        return r;
      } catch (err) {
        throw coded(redact(err && err.message ? err.message : err), 'set-messages');
      } finally {
        busy -= 1;
        scheduleIdle();
      }
    }

    function abortedError() {
      if (abortReason === 'timeout') return coded(`${name} turn ran past its time limit: ${limited.reason}`, 'timeout', limited);
      if (abortReason === 'route-lost') return coded(ROUTE_LOST_TEXT, 'route-lost');
      if (abortReason === 'disposed') return coded(`${name} was disposed during the turn`, 'disposed');
      return coded(`${name} turn aborted`, 'aborted');
    }

    async function hostCall({ incarnation: inc, tool }, ctl, run) {
      const granted = clock && (inc === undefined || inc === incarnation) ? clock.grant(tool, INTENT_SOCKET_TIMEOUT_MS) : null;
      if (!granted) return run(ctl);
      const extend = (ms) => {
        granted.extend(ms);
        if (ctl && typeof ctl.extend === 'function') ctl.extend(ms);
      };
      try {
        return await run({ ...ctl, extend });
      } finally {
        granted.close();
      }
    }

    async function turn(text, context, { timeoutMs = turnTimeoutMs, ceilingMs = turnCeilingMs, ...opts } = {}) {
      const p = await up(false);
      const mine = createTurnClock({ stallMs: timeoutMs, ceilingMs, setTimer, clearTimer, onStop: (limit) => abortWith('timeout', limit) });
      try {
        return await clockedTurn(p, mine, text, context, opts);
      } finally {
        mine.end();
      }
    }

    async function clockedTurn(p, mine, text, context, { retry = null, rebind = null }) {
      const turnModel = runModel;
      const first = await runTurn(p, text, context, mine);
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
          if (lastMessages) await p2.setMessages(lastMessages, lastOpts);
        } catch (err) {
          throw coded(redact(err && err.message ? err.message : err), 'set-messages');
        }
        if (abortReason) throw abortedError();
      } finally {
        restarting = false;
        scheduleIdle();
      }
      const second = await runTurn(p2, text, context, mine);
      standBy(second);
      return { ...second, costUsd: Math.round((first.costUsd + second.costUsd) * 1e6) / 1e6, numRequests: first.numRequests + second.numRequests };
    }

    async function runTurn(p, text, context, mine) {
      if (inflight) throw coded(`${name} is busy`, 'busy');
      abortReason = null;
      limited = null;
      aborting = null;
      clearIdle();
      const since = backend.health ? backend.health.mark() : 0;
      const run = p.turn(text, context);
      inflight = { proc: p, settled: run.then(() => {}, () => {}) };
      clock = mine;
      clock.progress();
      let result;
      try {
        result = await run;
      } catch (err) {
        const message = redact(err && err.message ? err.message : err);
        if (err && err.fault) throw refused(err.fault, message, p.pid);
        if (!abortReason) throw coded(message, 'turn-failed');
      } finally {
        dropLoss();
        clock = null;
        inflight = null;
        scheduleIdle();
      }
      if (abortReason) {
        if (aborting) await aborting;
        throw Object.assign(abortedError(), { partial: p.lastTurn || null }, result ? { result } : {});
      }
      noteResult(p, result, since);
      if (result.budgetStop) {
        say({ kind: 'budget-stop', proc: name, pid: p.pid });
        await stopProc(p);
      }
      return result;
    }

    function abortWith(reason, limit = null) {
      const f = inflight;
      const noted = { kind: 'abort', proc: name, reason, ...(limit ? { limit: limit.limit } : {}) };
      if (!f && restarting && !abortReason) {
        abortReason = reason;
        limited = limit;
        say({ ...noted, pid: proc ? proc.pid : null });
        return Promise.resolve(true);
      }
      if (!f || abortReason) return Promise.resolve(false);
      abortReason = reason;
      limited = limit;
      if (clock) clock.end();
      const p = f.proc;
      p.interrupt();
      say({ ...noted, pid: p.pid });
      if (reason === 'route-lost') say({ kind: 'route', proc: name, via: 'restart', retried: false });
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

    return { ensure, setMessages, turn, abort: () => abortWith('aborted'), status, dispose, stop, incarnation: () => incarnation, toolsOpen, hostCall, useModel, model: () => (proc ? runModel : wantModel) };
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
    over = true;
    for (const name of procs) handles[name].dispose();
    for (const h of members.values()) h.dispose();
  }

  return { procs: handles, replays: backend.replays === true, basisOf: backend.basisOf, status, reapOrphan, dispose, member, members: memberStatus, handle: (name) => handles[name] || members.get(name) || null };
}

module.exports = { createSupervisor, ROUTE_LOST_MS, ROUTE_LOST_TEXT, BUDGET_FUSE_USD, TURN_TIMEOUT_MS, TURN_CEILING_MS, INTERRUPT_WAIT_MS, WORKER_IDLE_MS };
