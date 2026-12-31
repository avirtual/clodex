'use strict';

const path = require('path');

const MAX_SOCKET_PATH = 100;

function validSocketPath(p) {
  if (typeof p !== 'string' || !/^\/[A-Za-z0-9._/-]*$/.test(p)) return false;
  if (Buffer.byteLength(p) > MAX_SOCKET_PATH) return false;
  const segments = p.slice(1).split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return false;
  const last = segments[segments.length - 1];
  return last.endsWith('.sock') && last !== '.sock';
}

function refuse(reason, e) {
  const code = e && e.code;
  return typeof code === 'string' ? { ok: false, reason, code } : { ok: false, reason };
}

function lstatOrNull(fs, p) {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw e;
  }
}

function parentFault(st, uid) {
  if (!st.isDirectory()) return 'parent-not-dir';
  if (st.uid !== uid) return 'parent-owner';
  if ((st.mode & 0o777) !== 0o700) return 'parent-mode';
  return null;
}

function connectOutcome(net, p, timeoutMs) {
  return new Promise((resolve) => {
    const conn = net.createConnection({ path: p });
    let timer = null;
    const settle = (outcome) => {
      clearTimeout(timer);
      conn.destroy();
      resolve(outcome);
    };
    timer = setTimeout(() => settle('timeout'), timeoutMs);
    conn.on('connect', () => settle('connected'));
    conn.on('error', (e) => settle(e && e.code));
  });
}

async function prepareSocket(p, deps) {
  try {
    const {
      fs = require('fs'),
      net = require('net'),
      getuid = () => process.getuid(),
      connectTimeoutMs = 1000,
    } = deps || {};
    if (!validSocketPath(p)) return refuse('bad-path');

    const parent = path.dirname(p);
    let parentStat = lstatOrNull(fs, parent);
    if (!parentStat) {
      try {
        fs.mkdirSync(parent, { mode: 0o700 });
      } catch (e) {
        if (e && e.code === 'ENOENT') return refuse('parent-missing', e);
        throw e;
      }
      parentStat = fs.lstatSync(parent);
    }
    const fault = parentFault(parentStat, getuid());
    if (fault) return refuse(fault);

    const entry = lstatOrNull(fs, p);
    if (!entry) return { ok: true, replacedStale: false };
    if (!entry.isSocket()) return refuse('not-a-socket');
    const outcome = await connectOutcome(net, p, connectTimeoutMs);
    if (outcome === 'ENOENT') return { ok: true, replacedStale: false };
    if (outcome !== 'ECONNREFUSED') return refuse('in-use');
    fs.unlinkSync(p);
    return { ok: true, replacedStale: true };
  } catch (e) {
    return refuse('error', e);
  }
}

function finishSocket(p, deps) {
  try {
    const { fs = require('fs'), getuid = () => process.getuid() } = deps || {};
    if (!fs.lstatSync(p).isSocket()) return refuse('socket-mode');
    fs.chmodSync(p, 0o600);
    const st = fs.lstatSync(p);
    const uid = getuid();
    if (!st.isSocket() || st.uid !== uid || (st.mode & 0o777) !== 0o600) return refuse('socket-mode');
    const fault = parentFault(fs.lstatSync(path.dirname(p)), uid);
    return fault ? refuse(fault) : { ok: true };
  } catch (e) {
    return refuse('error', e);
  }
}

module.exports = { validSocketPath, prepareSocket, finishSocket, MAX_SOCKET_PATH };
