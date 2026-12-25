'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SEAT_WRAP_ENV = 'CLODEX_SEAT_WRAP';
const SEAT_SANDBOX_ENV = 'CLODEX_SEAT_SANDBOXED';
const SANDBOX_SKIP_REASON = 'seat sandbox: ps cannot start';
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const EXEC_SECRET_ENV = ['CLODEX_CLIENT_TOKEN', 'CLODEX_AGENT_CRED'];
const GLOB_RE = /[*?[]/;

function expandHome(p, home) {
  if (p === '~') return home;
  return p.startsWith('~/') ? path.join(home, p.slice(2)) : p;
}

function realAnchor(p, fsImpl) {
  const segs = p.split(path.sep).filter(Boolean);
  const firstGlob = segs.findIndex((s) => GLOB_RE.test(s));
  for (let head = firstGlob === -1 ? segs.length : firstGlob; head > 0; head--) {
    const probe = path.sep + segs.slice(0, head).join(path.sep);
    try { return path.join(fsImpl.realpathSync(probe), ...segs.slice(head)); } catch {}
  }
  return p;
}

function quote(s) {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function globRegex(p) {
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    const close = ch === '[' ? p.indexOf(']', i + 2) : -1;
    if (ch === '*' && p[i + 1] === '*') { out += '.*'; i++; }
    else if (ch === '*') out += '[^/]*';
    else if (ch === '?' || ch === '"') out += ch === '?' ? '[^/]' : '.';
    else if (close > i && !p.slice(i + 1, close).includes('"')) { out += p.slice(i, close + 1); i = close; }
    else if (/[.+^${}()|[\]\\]/.test(ch)) out += `\\${ch}`;
    else out += ch;
  }
  return `#"^${out}(/.*)?$"`;
}

function filtersFor(p, home, fsImpl) {
  const raw = expandHome(p, home);
  const out = [];
  for (const q of new Set([raw, realAnchor(raw, fsImpl)])) {
    if (GLOB_RE.test(q)) out.push(`(regex ${globRegex(q)})`);
    else out.push(`(literal ${quote(q)})`, `(subpath ${quote(q)})`);
  }
  return out;
}

function seatProfile({ denyRead = [], denyWrite = [], home = os.homedir(), fsImpl = fs }) {
  const rule = (op, list) => {
    const filters = [...new Set(list.flatMap((p) => filtersFor(p, home, fsImpl)))];
    return filters.length ? `(deny ${op} ${filters.join(' ')})` : '';
  };
  return ['(version 1)', '(allow default)', rule('file-read*', denyRead), rule('file-write*', denyWrite)].filter(Boolean).join('\n');
}

function seatWrapFor({ guard, home = os.homedir(), platform = process.platform, fsImpl = fs, sandboxExec = SANDBOX_EXEC }) {
  const sandbox = guard && guard.sandbox;
  if (!sandbox || platform !== 'darwin') return null;
  const files = sandbox.filesystem || {};
  const profile = seatProfile({ denyRead: files.denyRead || [], denyWrite: files.denyWrite || [], home, fsImpl });
  const envVars = sandbox.credentials && Array.isArray(sandbox.credentials.envVars) ? sandbox.credentials.envVars : [];
  const denied = envVars.filter((e) => e && e.mode === 'deny' && typeof e.name === 'string').map((e) => e.name);
  return { argv: [sandboxExec, '-p', profile], env: [...new Set([...denied, ...EXEC_SECRET_ENV])] };
}

module.exports = { seatWrapFor, seatProfile, SEAT_WRAP_ENV, SEAT_SANDBOX_ENV, SANDBOX_SKIP_REASON, SANDBOX_EXEC, EXEC_SECRET_ENV };
