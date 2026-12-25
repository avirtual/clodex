'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const {
  Worker, isMainThread, parentPort, workerData, MessageChannel, receiveMessageOnPort,
} = require('worker_threads');

const LOCK_FILES = Object.freeze({ data: '.host-data.lock', home: '.host-home.lock' });
const OWNER_FILES = Object.freeze({ data: '.host-data.owner', home: '.host-home.owner' });
const HOST_LOCK_FILE_NAMES = Object.freeze([LOCK_FILES.data, OWNER_FILES.data, LOCK_FILES.home, OWNER_FILES.home]);
const OVERRIDE_VAR = 'CLODEX_HOST_LOCK';
const DEFAULT_TIMEOUT_MS = 5000;
const HOLDER_MARGIN_MS = 1500;
const HOLDER_SCRIPT = path.join(__dirname, 'host-folder-lock-holder.js');
const HOLDER_ENV_KEEP = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ'];
const OWNER_V = 1;

const ERASE = 'two copies of Clodex on one data folder or one Clodex home erase each other\'s records';
const OVERRIDE_WARNING = `folder lock off: ownership disabled by the operator's override (${OVERRIDE_VAR}=off); ${ERASE}`;
const UNSUPPORTED_WARNING = `folder lock off: ownership not available on this runtime (no node:sqlite; Node 22.13 or newer has it); ${ERASE}`;
const UNKNOWN_ADVICE = `fix the folder's permissions or move it to a local disk; ${OVERRIDE_VAR}=off starts without the lock, at the cost that ${ERASE}`;

if (!isMainThread && workerData && workerData.hostFolderLockHolder) {
  const { execPath, script, args, env, flag, port } = workerData;
  let answered = false;
  let buf = '';
  const answer = (msg) => {
    if (answered) return;
    answered = true;
    port.postMessage(msg);
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  };
  let child;
  try {
    child = spawn(execPath, [script, ...args], { stdio: ['pipe', 'pipe', 'ignore'], env });
  } catch (e) {
    answer({ error: e.code || e.message });
  }
  if (child) {
    Atomics.store(flag, 1, child.pid || 0);
    child.on('error', (e) => answer({ error: e.code || e.message }));
    child.stdout.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl >= 0) answer({ line: buf.slice(0, nl) });
    });
    child.on('exit', (code, signal) => {
      if (!answered) answer({ exited: signal || code });
      else parentPort.postMessage({ exited: signal || code });
    });
    parentPort.on('message', (m) => { if (m === 'release') child.kill('SIGKILL'); });
  }
}

function holderEnv(env) {
  const out = { ELECTRON_RUN_AS_NODE: '1' };
  for (const k of HOLDER_ENV_KEEP) if (env[k] !== undefined) out[k] = env[k];
  return out;
}

function runHolder({ execPath, script, args, env, waitMs }) {
  const { port1, port2 } = new MessageChannel();
  const flag = new Int32Array(new SharedArrayBuffer(8));
  const worker = new Worker(__filename, {
    workerData: { hostFolderLockHolder: true, execPath, script, args, env, flag, port: port2 },
    transferList: [port2],
  });
  worker.on('error', () => {});
  Atomics.wait(flag, 0, 0, waitMs + HOLDER_MARGIN_MS);
  const got = receiveMessageOnPort(port1);
  port1.close();
  return { worker, pid: Atomics.load(flag, 1), msg: got ? got.message : null };
}

function parseLine(line) {
  try {
    const o = JSON.parse(line);
    if (o && typeof o === 'object' && typeof o.state === 'string') return o;
  } catch {}
  return null;
}

function readOwner(folder, which) {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(folder, OWNER_FILES[which]), 'utf8'));
    if (!o || o.v !== OWNER_V) return null;
    if (!Number.isInteger(o.pid) || typeof o.kind !== 'string' || typeof o.version !== 'string' || typeof o.startedAt !== 'string') return null;
    return { v: o.v, pid: o.pid, kind: o.kind, version: o.version, hostname: typeof o.hostname === 'string' ? o.hostname : '', startedAt: o.startedAt };
  } catch { return null; }
}

function writeOwner(folder, which, owner) {
  const file = path.join(folder, OWNER_FILES[which]);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(owner)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function interpret(run, folders) {
  const { msg } = run;
  const unknown = (code, message) => ({ ok: false, why: 'unknown', folder: folders.data, code, message });
  if (!msg) return unknown('HOLDER_TIMEOUT', 'the lock holder gave no answer in time');
  if (msg.error) return unknown('HOLDER_SPAWN', `the lock holder could not be started: ${msg.error}`);
  if (msg.exited !== undefined) return unknown('HOLDER_EXIT', `the lock holder exited (${msg.exited}) without an answer`);
  const a = parseLine(msg.line);
  if (!a) return unknown('HOLDER_OUTPUT', 'the lock holder printed something that is not an answer');
  if (a.state === 'held') return { ok: true };
  if (a.state === 'unsupported') return { ok: true, degraded: 'unsupported' };
  const which = a.which === 'home' ? 'home' : 'data';
  if (a.state === 'busy') return { ok: false, why: 'busy', folder: folders[which], owner: readOwner(folders[which], which) };
  if (a.state === 'unknown') return { ...unknown(String(a.code || 'ERROR'), String(a.message || 'no message')), folder: folders[which] };
  return unknown('HOLDER_OUTPUT', `the lock holder answered ${a.state}`);
}

function killHolder(run) {
  if (run.pid > 0) { try { process.kill(run.pid, 'SIGKILL'); } catch {} }
  run.worker.terminate();
}

function warn(log, message) {
  if (log && typeof log.warn === 'function') log.warn('host-lock', message);
}

function takeHostFolders(opts) {
  const {
    userDataPath, home, kind, version, onLost, log,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    env = process.env,
    execPath = process.execPath,
    holderScript = HOLDER_SCRIPT,
    hostname = os.hostname(),
  } = opts;
  const override = env[OVERRIDE_VAR];
  delete env[OVERRIDE_VAR];
  if (override === 'off') {
    warn(log, OVERRIDE_WARNING);
    return { ok: true, degraded: 'override' };
  }
  const folders = { data: path.resolve(userDataPath), home: path.resolve(home) };
  for (const which of ['data', 'home']) {
    try { fs.mkdirSync(folders[which], { recursive: true }); } catch (e) {
      return { ok: false, why: 'unknown', folder: folders[which], code: e.code || 'ERROR', message: e.message };
    }
  }
  const childEnv = holderEnv(env);
  const args = [path.join(folders.data, LOCK_FILES.data), path.join(folders.home, LOCK_FILES.home), String(timeoutMs)];
  const owner = { v: OWNER_V, pid: process.pid, kind: String(kind || ''), version: String(version || ''), hostname: String(hostname || ''), startedAt: new Date().toISOString() };

  let released = false;
  let lost = false;
  let current = null;

  const attempt = () => {
    const run = runHolder({ execPath, script: holderScript, args, env: childEnv, waitMs: timeoutMs });
    const answer = interpret(run, folders);
    if (!answer.ok || answer.degraded) { killHolder(run); return { run: null, answer }; }
    for (const which of ['data', 'home']) {
      try { writeOwner(folders[which], which, owner); } catch (e) { warn(log, `owner file not written in ${folders[which]}: ${e.message}`); }
    }
    return { run, answer };
  };

  const watch = (run) => {
    current = run;
    run.worker.on('message', (m) => {
      if (released || lost || current !== run || m.exited === undefined) return;
      const again = attempt();
      if (again.run) {
        warn(log, `folder lock holder exited (${m.exited}); ownership taken again`);
        watch(again.run);
        return;
      }
      lost = true;
      current = null;
      if (typeof onLost === 'function') onLost(again.answer);
    });
    run.worker.unref();
  };

  const first = attempt();
  if (!first.run) {
    if (first.answer.degraded) warn(log, UNSUPPORTED_WARNING);
    return first.answer;
  }
  watch(first.run);
  return {
    ok: true,
    holderPid: () => (current ? current.pid : 0),
    release: () => {
      released = true;
      if (current) killHolder(current);
      current = null;
    },
  };
}

function refusalLine(answer) {
  if (answer.why === 'busy') {
    const o = answer.owner;
    const recorded = o ? ` (last recorded owner: ${o.kind} ${o.version}, pid ${o.pid}, since ${o.startedAt})` : '';
    return `refusing to start: ${answer.folder} is in use by another Clodex${recorded}`;
  }
  return `refusing to start: could not establish ownership of ${answer.folder} (${answer.code}: ${answer.message})`;
}

function heldLine({ userDataPath, home }) {
  return `ownership held: data folder ${userDataPath}, Clodex home ${home} (one cooperating host per supported file system)`;
}

module.exports = {
  takeHostFolders, refusalLine, heldLine, readOwner,
  LOCK_FILES, OWNER_FILES, HOST_LOCK_FILE_NAMES, OVERRIDE_VAR, DEFAULT_TIMEOUT_MS, HOLDER_MARGIN_MS,
  OVERRIDE_WARNING, UNSUPPORTED_WARNING, UNKNOWN_ADVICE,
};
