'use strict';

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { atomicWriteFileSync } = require('./fs-util');
const { liveHolder } = require('./headless-lock');
const { listenersText } = require('./headless-startup-report');

const RECORD_FILE = '.node-record.json';
const SOCKET_FILE = '.node.sock';
const RECORD_V = 1;
const MODE = 'background';
const SOCKET_PATH_LIMIT = Object.freeze({ darwin: 103, linux: 107 });
const REQUEST_LIMIT_BYTES = 4096;
const REQUEST_WAIT_MS = 2000;
const MAX_CONNECTIONS = 8;
const ANSWER_LIMIT_CHARS = 64 * 1024;
const ANSWER_WAIT_MS = 5000;
const STOP_WAIT_MS = 30000;
const STOP_POLL_MS = 50;
const REFUSAL = Object.freeze({ ok: false, error: 'refused' });
const NO_NODE = 'no background node for this data folder';
const NOTHING_CHANGED = 'nothing was changed';
const NOBODY_LISTENS = new Set(['ENOENT', 'ECONNREFUSED', 'ENOTSOCK']);

function lineWriter(stream) {
  stream.on('error', () => {});
  return (line) => { stream.write(`${line}\n`); };
}

function canonicalFolder(folder) {
  const abs = path.resolve(folder);
  try { return fs.realpathSync.native(abs); } catch (e) {
    const parent = path.dirname(abs);
    return e.code === 'ENOENT' && parent !== abs ? path.join(canonicalFolder(parent), path.basename(abs)) : abs;
  }
}

function controlFolders(userDataPath, home) {
  const data = canonicalFolder(userDataPath);
  return { data, home: canonicalFolder(home), record: path.join(data, RECORD_FILE), socket: path.join(data, SOCKET_FILE) };
}

function socketPathProblem(socket, platform = process.platform) {
  const limit = SOCKET_PATH_LIMIT[platform] || SOCKET_PATH_LIMIT.darwin;
  const bytes = Buffer.byteLength(socket);
  if (bytes <= limit) return null;
  return `the path of the control socket is ${bytes} bytes long and the limit is ${limit}: ${socket} (use a data folder with a shorter path)`;
}

function parseRecord(text) {
  const r = JSON.parse(text);
  const strings = ['incarnation', 'version', 'startedAt', 'data', 'home', 'socket', 'key'];
  const whole = r && r.v === RECORD_V && r.mode === MODE && Number.isInteger(r.pid) && r.pid > 0 && strings.every((k) => typeof r[k] === 'string' && r[k]);
  return whole ? r : null;
}

function readRecord(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    return e.code === 'ENOENT' ? { none: true } : { why: e.code || 'ERROR' };
  }
  try {
    const record = parseRecord(text);
    if (record) return { record };
  } catch {}
  return { why: 'not a record' };
}

function removeSocket(socket) {
  let st;
  try { st = fs.lstatSync(socket); } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  if (!st.isSocket()) throw new Error(`${socket} is not a socket and was left as it is`);
  fs.unlinkSync(socket);
}

function clearLeftovers({ record, socket }) {
  try { fs.unlinkSync(record); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  removeSocket(socket);
}

const digest = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : '').digest();
const sameSecret = (given, wanted) => crypto.timingSafeEqual(digest(given), digest(wanted));

function openControl({
  folders, version, status, stop,
  pid = process.pid,
  startedAt = Date.now() - Math.round(process.uptime() * 1000),
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const incarnation = crypto.randomUUID();
  const key = crypto.randomBytes(32).toString('hex');
  const about = { incarnation, pid, version, startedAt: new Date(startedAt).toISOString() };
  const ops = {
    status: (reply, hangUp) => reply({ ok: true, ...about, uptimeMs: Math.max(0, now() - startedAt), ...status() }, hangUp),
    stop: (reply) => reply({ ok: true, incarnation, state: 'stopping' }, (err) => { if (!err) stop(); }),
  };

  function admitted(line) {
    let req = null;
    try { req = JSON.parse(line); } catch {}
    if (!req || typeof req !== 'object') return null;
    const right = [sameSecret(req.incarnation, incarnation), sameSecret(req.key, key)];
    return right.every(Boolean) && Object.hasOwn(ops, req.op) ? ops[req.op] : null;
  }

  function serve(sock) {
    let heard = Buffer.alloc(0);
    let answered = false;
    let timer = null;
    const hangUp = () => sock.destroy();
    const reply = (answer, then) => {
      answered = true;
      clearTimer(timer);
      sock.write(`${JSON.stringify(answer)}\n`, then);
    };
    const refuse = () => reply(REFUSAL, hangUp);
    timer = setTimer(refuse, REQUEST_WAIT_MS);
    sock.on('error', () => {});
    sock.on('close', () => { answered = true; clearTimer(timer); });
    sock.on('data', (chunk) => {
      if (answered) return;
      heard = Buffer.concat([heard, chunk]);
      const end = heard.indexOf('\n');
      if (heard.length > REQUEST_LIMIT_BYTES) { refuse(); return; }
      if (end < 0) return;
      const op = end === heard.length - 1 ? admitted(heard.toString('utf8', 0, end)) : null;
      if (op) op(reply, hangUp);
      else refuse();
    });
  }

  const server = net.createServer(serve);
  server.maxConnections = MAX_CONNECTIONS;
  const opened = new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.on('error', reject);
  });
  opened.catch(() => {});
  const umask = process.umask(0o177);
  try { server.listen(folders.socket); } finally { process.umask(umask); }

  function publish() {
    const record = { v: RECORD_V, mode: MODE, ...about, data: folders.data, home: folders.home, socket: folders.socket, key };
    atomicWriteFileSync(folders.record, `${JSON.stringify(record, null, 2)}\n`);
  }

  function release() {
    const { record } = readRecord(folders.record);
    if (record && record.incarnation === incarnation) { try { fs.unlinkSync(folders.record); } catch {} }
    if (!server.listening) return;
    try { removeSocket(folders.socket); } catch {}
    server.close();
  }

  return { opened, publish, release };
}

function ask({ socket, request, waitMs, setTimer, clearTimer }) {
  return new Promise((resolve) => {
    let text = '';
    let connected = false;
    const sock = net.connect(socket);
    const closed = new Promise((done) => { sock.once('close', done); });
    let timer = null;
    const settle = (outcome) => {
      clearTimer(timer);
      if (!outcome.answer) sock.destroy();
      resolve({ ...outcome, sock, closed });
    };
    timer = setTimer(() => settle({ silent: true }), waitMs);
    sock.setEncoding('utf8');
    sock.on('connect', () => { connected = true; sock.write(`${JSON.stringify(request)}\n`); });
    sock.on('error', (e) => {
      if (connected) settle({ silent: true });
      else settle(NOBODY_LISTENS.has(e.code) ? { stale: true } : { code: e.code || e.message });
    });
    sock.on('close', () => settle({ silent: true }));
    sock.on('data', (d) => {
      text += d;
      const end = text.indexOf('\n');
      if (end < 0 && text.length <= ANSWER_LIMIT_CHARS) return;
      let answer = null;
      try { answer = JSON.parse(text.slice(0, end)); } catch {}
      if (answer && answer.ok === false) settle({ refused: true });
      else if (answer && answer.ok === true && answer.incarnation === request.incarnation) settle({ answer });
      else settle({ silent: true });
    });
  });
}

function uptimeText(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return `${Math.floor(ms / 1000)} s`;
  const [days, hours, rest] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  return [days && `${days} d`, (days || hours) && `${hours} h`, `${rest} min`].filter(Boolean).join(' ');
}

function statusLines({ answer, userDataPath }) {
  return [
    `Clodex node running in the background, pid ${answer.pid}`,
    `version ${answer.version}, started ${answer.startedAt}, up ${uptimeText(answer.uptimeMs)}`,
    `data folder: ${userDataPath}`,
    `listening: ${listenersText(answer.listeners)}`,
    `${answer.sessions} session${answer.sessions === 1 ? '' : 's'}`,
  ];
}

async function askBackgroundNode({
  op, userDataPath, home,
  say = lineWriter(process.stdout),
  complain = lineWriter(process.stderr),
  holder = liveHolder,
  probe = (pid) => process.kill(pid, 0),
  answerWaitMs = ANSWER_WAIT_MS,
  stopWaitMs = STOP_WAIT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const folders = controlFolders(userDataPath, home);
  const failed = (...lines) => { lines.forEach((line) => complain(line)); return 1; };
  const { record, none, why } = readRecord(folders.record);
  if (none) {
    const pid = fs.existsSync(folders.socket) ? null : holder({ file: path.join(folders.data, 'headless.pid') });
    return failed(NO_NODE, ...(pid ? [`the node on this folder (pid ${pid}) was not started with --background: stop it from its own terminal or service`] : []));
  }
  if (!record) return failed(`the record of the background node cannot be read (${why}): ${NOTHING_CHANGED}`);
  if (record.data !== folders.data || record.home !== folders.home || record.socket !== folders.socket) {
    return failed(`the record in this data folder is of another folder (data folder ${record.data}, Clodex home ${record.home}): ${NOTHING_CHANGED}`);
  }
  const { pid, incarnation, key } = record;
  const stillRecorded = () => {
    const seen = readRecord(folders.record);
    return !seen.none && !(seen.record && seen.record.incarnation !== incarnation);
  };
  const pidFile = path.join(folders.data, 'headless.pid');
  let lockText = null;
  if (op === 'stop') { try { lockText = fs.readFileSync(pidFile, 'utf8'); } catch {} }
  const heldByNode = () => holder({ file: pidFile, fs: { readFileSync: () => lockText } }) === pid;
  const probed = () => { try { probe(pid); return true; } catch (e) { return e.code === 'EPERM'; } };
  const running = op === 'stop' && heldByNode() ? heldByNode : probed;
  const got = await ask({ socket: folders.socket, request: { op, incarnation, key }, waitMs: answerWaitMs, setTimer, clearTimer });
  if (got.stale) {
    return failed(stillRecorded() ? `stale: the node this folder records (pid ${pid}) is not answering, nothing listens on its socket; ${NOTHING_CHANGED}` : NO_NODE);
  }
  if (got.refused) return failed(`refused: the node on this folder does not accept the record found here; ${NOTHING_CHANGED}`);
  if (got.code) return failed(`the control socket of the node (pid ${pid}) cannot be reached (${got.code}); ${NOTHING_CHANGED}`);
  if (got.silent) return failed(`not answering: the node (pid ${pid}) gave no answer; this command changed nothing`);
  if (op === 'status') {
    got.sock.destroy();
    statusLines({ answer: got.answer, userDataPath }).forEach((line) => say(line));
    return 0;
  }

  let timer = null;
  let pause = null;
  let ranOut = false;
  const late = new Promise((resolve) => { timer = setTimer(() => { ranOut = true; resolve(); }, stopWaitMs); });
  const stillStopping = () => {
    got.sock.destroy();
    complain(`still stopping: the node (pid ${pid}) has not ended within ${Math.round(stopWaitMs / 1000)} s`);
    return 3;
  };
  await Promise.race([got.closed, late]);
  if (ranOut) return stillStopping();
  if (stillRecorded()) {
    clearTimer(timer);
    return failed(`not confirmed: the node (pid ${pid}) closed the connection and its record is still there`);
  }
  while (!ranOut && running()) {
    await Promise.race([late, new Promise((resolve) => { pause = setTimer(resolve, STOP_POLL_MS); })]);
    clearTimer(pause);
  }
  clearTimer(timer);
  if (ranOut) return stillStopping();
  say(`Clodex node stopped, pid ${pid}`);
  return 0;
}

module.exports = {
  RECORD_FILE, SOCKET_FILE, REQUEST_LIMIT_BYTES, REQUEST_WAIT_MS, MAX_CONNECTIONS, ANSWER_WAIT_MS, STOP_WAIT_MS,
  REFUSAL, NO_NODE, lineWriter, controlFolders, socketPathProblem, readRecord, clearLeftovers, openControl, askBackgroundNode, uptimeText,
};
