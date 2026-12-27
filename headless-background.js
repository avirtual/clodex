'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ensureDir } = require('./fs-util');
const { maskSecrets } = require('./log-mask');
const { ALLOW_ENV, inspectorAllowed, isInspectFlag } = require('./inspector-guard');
const { controlFolders, lineWriter, socketPathProblem } = require('./headless-control');
const { SUPERVISED_ENV } = require('./headless-restart');
const { listenersText, restoreText, startupLine } = require('./headless-startup-report');

const BACKGROUND_FLAG = '--background';
const STARTABLE_FLAG = '--startable';
const HOST_COMMANDS = Object.freeze([BACKGROUND_FLAG, '--status', '--stop', STARTABLE_FLAG]);
const NONCE_ENV = 'CLODEX_LAUNCH_NONCE';
const OUTPUT_FILE = 'clodex-background.out';
const OUTPUT_LIMIT_BYTES = 256 * 1024;
const TAIL_BYTES = 4096;
const TAIL_LINES = 20;
const RESTORE_WAIT_MS = 15000;
const ACK_WAIT_MS = 10000;
const LAUNCH_WAIT_MS = 60000;
const STOP_WAIT_MS = 10000;
const DRAIN_WAIT_MS = 1000;
const NONE_LEFT = 'no node was left running';

const seconds = (ms) => `${Math.round(ms / 1000)} s`;

function parseHostArgs(args) {
  const unknown = args.find((a) => a.startsWith('--') && !HOST_COMMANDS.includes(a));
  const asked = HOST_COMMANDS.filter((c) => args.includes(c));
  let refusal = null;
  if (unknown) refusal = `unknown option ${unknown.split('=')[0]}`;
  else if (asked.length > 1) refusal = `${asked.join(' and ')} cannot be used together`;
  return { command: asked[0] || null, refusal };
}

function takeLaunchNonce(env) {
  const nonce = env[NONCE_ENV];
  delete env[NONCE_ENV];
  return /^[0-9a-f]{64}$/.test(nonce || '') ? nonce : null;
}

function openOutput(home) {
  ensureDir(home);
  const { O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW = 0 } = fs.constants;
  const file = path.join(home, OUTPUT_FILE);
  const fd = fs.openSync(file, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW, 0o600);
  fs.fchmodSync(fd, 0o600);
  return { file, fd, size: fs.fstatSync(fd).size };
}

function outputTail({ file, size: before }) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const from = size < before ? 0 : before;
    const start = Math.max(from, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    const text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, start));
    const whole = start > from ? text.slice(text.indexOf('\n') + 1) : text;
    return maskSecrets(whole).split('\n').filter((l) => l.trim()).slice(-TAIL_LINES);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function startedLines({ pid, userDataPath, report }) {
  return [
    `Clodex node started in the background, pid ${pid}`,
    `data folder: ${userDataPath}`,
    `listening: ${listenersText(report.listeners)}`,
    restoreText(report.restore).join(', '),
    'to stop it: node headless-main.js --stop',
  ];
}

function launchBackground({
  script, home, userDataPath, env,
  execPath = process.execPath,
  execArgv = process.execArgv,
  allowInspector = inspectorAllowed(),
  spawn = require('child_process').spawn,
  nonce = crypto.randomBytes(32).toString('hex'),
  say = lineWriter(process.stdout),
  complain = lineWriter(process.stderr),
  launchWaitMs = LAUNCH_WAIT_MS,
  stopWaitMs = STOP_WAIT_MS,
  drainWaitMs = DRAIN_WAIT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const tooLong = socketPathProblem(controlFolders(userDataPath, home).socket);
  if (tooLong) {
    complain(`background start refused: ${tooLong}`);
    return Promise.resolve(1);
  }
  const childEnv = { ...env, [NONCE_ENV]: nonce };
  delete childEnv[SUPERVISED_ENV];
  if (allowInspector) childEnv[ALLOW_ENV] = '1';
  const nodeFlags = allowInspector ? execArgv : execArgv.filter((a) => !isInspectFlag(a));
  let output = null;
  let child;
  try {
    output = openOutput(home);
    child = spawn(execPath, [...nodeFlags, script], {
      env: childEnv, detached: true, stdio: ['ignore', output.fd, output.fd, 'ipc'],
    });
  } catch (e) {
    complain(`background start failed: ${e.message}`);
    return Promise.resolve(1);
  } finally {
    if (output) fs.closeSync(output.fd);
  }

  return new Promise((resolve) => {
    let phase = 'starting';
    let report = null;
    let why = '';
    let ended = null;
    let timer = null;
    const notes = [];
    const arm = (ms, fn) => { clearTimer(timer); timer = setTimer(fn, ms); };
    const hangUp = () => { if (child.connected) child.disconnect(); };
    const finish = (code, print, lines) => {
      phase = 'over';
      clearTimer(timer);
      hangUp();
      child.unref();
      lines.forEach((line) => print(line));
      resolve(code);
    };
    const failed = (last) => {
      const tail = outputTail(output);
      finish(1, complain, [
        `background start failed: ${why}`, ...notes,
        ...(tail.length ? [`output written to ${output.file} during this launch:`, ...tail] : []),
        last,
      ]);
    };
    const terminate = () => {
      arm(stopWaitMs, () => failed(`the node is still running, pid ${child.pid}: it did not stop within ${seconds(stopWaitMs)} of SIGTERM`));
      child.kill('SIGTERM');
    };
    const fail = (reason, { signalNow = false } = {}) => {
      if (phase === 'stopping' || phase === 'over') return;
      phase = 'stopping';
      why = reason;
      hangUp();
      if (ended) failed(NONE_LEFT);
      else if (signalNow) terminate();
      else arm(stopWaitMs, terminate);
    };
    const failEnded = () => fail(`the node ${ended} before it was up`);
    const answered = (m) => {
      if (m.nonce !== nonce) { fail('the answer did not carry the nonce of this launch'); return; }
      if (m.type === 'note') { notes.push(String(m.text)); return; }
      if (ended) return;
      if (m.type === 'ready' && phase === 'starting') {
        report = m.report;
        if (!report || report.complete !== true) { fail(report ? startupLine(report) : 'the node sent no startup report'); return; }
        phase = 'acked';
        arm(launchWaitMs, () => fail('the node did not confirm that it runs on', { signalNow: true }));
        child.send({ type: 'ack', nonce }, () => {});
      } else if (m.type === 'running' && phase === 'acked') {
        finish(0, say, startedLines({ pid: child.pid, userDataPath, report }));
      }
    };

    arm(launchWaitMs, () => fail(`the node was not ready within ${seconds(launchWaitMs)}`, { signalNow: true }));
    child.on('message', (m) => { if (phase !== 'over' && m && typeof m === 'object') answered(m); });
    child.on('disconnect', () => {
      if (phase !== 'starting' && phase !== 'acked') return;
      if (ended) failEnded();
      else arm(drainWaitMs, () => fail('the node closed the launch channel before it was up'));
    });
    child.on('exit', (code, signal) => {
      ended = signal ? `was ended by ${signal}` : `ended with exit code ${code}`;
      if (phase === 'stopping') failed(NONE_LEFT);
      else if (phase !== 'over' && child.connected) arm(drainWaitMs, failEnded);
      else if (phase !== 'over') failEnded();
    });
    child.on('error', (e) => {
      if (child.pid !== undefined || phase === 'over') return;
      ended = 'did not start';
      fail(`could not start ${execPath}: ${e.code || e.message}`);
    });
  });
}

function capOutput(streams, limit = OUTPUT_LIMIT_BYTES) {
  let written = 0;
  let full = false;
  for (const stream of streams) {
    const write = stream.write.bind(stream);
    stream.write = (chunk, encoding, cb) => {
      const done = typeof encoding === 'function' ? encoding : cb;
      const size = Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : undefined);
      if (!full && written + size <= limit) {
        written += size;
        return write(chunk, encoding, cb);
      }
      if (!full) {
        full = true;
        write(`\n[clodex] ${limit} bytes written in this run: further output is dropped\n`);
      }
      if (typeof done === 'function') process.nextTick(done);
      return true;
    };
  }
}

function joinLaunch(nonce, { proc = process, setTimer = setTimeout, clearTimer = clearTimeout, defer = setImmediate } = {}) {
  if (!nonce || typeof proc.send !== 'function') return null;
  let state = 'starting';
  const send = (message, done = () => {}) => {
    if (!proc.connected) { done(); return; }
    proc.send({ ...message, nonce }, () => done());
  };

  function adoptConsole(log) {
    for (const stream of [proc.stdout, proc.stderr]) stream.consoleClosed = true;
    capOutput([proc.stdout, proc.stderr]);
    const { error } = log;
    log.error = (tag, message) => {
      error(tag, message);
      if (state === 'starting' && tag === 'startup') send({ type: 'note', text: maskSecrets(message) });
    };
  }

  function trimOutput(fd = 1) {
    try {
      const st = fs.fstatSync(fd);
      if (st.isFile() && st.size > OUTPUT_LIMIT_BYTES) fs.ftruncateSync(fd, 0);
    } catch {}
  }

  function announce({ listeners, restore, opened, report, publish, stop, restoreWaitMs = RESTORE_WAIT_MS, ackWaitMs = ACK_WAIT_MS }) {
    let timer = null;
    const end = (why) => {
      if (state === 'over') return;
      state = 'over';
      clearTimer(timer);
      stop(why);
    };
    const giveUp = (reason) => end(`background launch not acknowledged (${reason})`);
    const broken = (what, e) => {
      if (state === 'over') return;
      const text = `${what}: ${e.message}`;
      send({ type: 'note', text });
      end(`background launch failed (${text})`);
    };
    const channelClosed = () => giveUp('the launcher closed the channel');
    proc.on('disconnect', channelClosed);
    proc.on('message', (m) => {
      if (state !== 'ready' || !m || m.type !== 'ack' || m.nonce !== nonce) return;
      try { publish(); } catch (e) { broken('the record of the node could not be written', e); return; }
      state = 'over';
      clearTimer(timer);
      defer(() => defer(() => send({ type: 'running' }, () => { if (proc.connected) proc.disconnect(); })));
    });
    if (!proc.connected) { channelClosed(); return Promise.resolve(); }
    const restored = new Promise((resolve) => {
      const late = setTimer(() => resolve(null), restoreWaitMs);
      restore.then((rows) => { clearTimer(late); resolve(rows); });
    });
    return Promise.all([listeners, restored, opened]).then(([rows, restoreRows]) => {
      if (state !== 'starting') return;
      state = 'ready';
      timer = setTimer(() => giveUp(`no answer within ${seconds(ackWaitMs)}`), ackWaitMs);
      send({ type: 'ready', report: report(rows, restoreRows) });
    }, (e) => broken('the control socket could not be opened', e));
  }

  return { adoptConsole, trimOutput, announce };
}

module.exports = {
  BACKGROUND_FLAG, STARTABLE_FLAG, NONCE_ENV, OUTPUT_FILE, OUTPUT_LIMIT_BYTES,
  RESTORE_WAIT_MS, ACK_WAIT_MS, LAUNCH_WAIT_MS, STOP_WAIT_MS, DRAIN_WAIT_MS,
  parseHostArgs, takeLaunchNonce, launchBackground, joinLaunch, capOutput, openOutput, outputTail,
};
