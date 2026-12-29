'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DATA_WRITE_OPEN } = require('./credential-sandbox');

const SEAT_WRAP_ENV = 'CLODEX_SEAT_WRAP';
const SEAT_SANDBOX_ENV = 'CLODEX_SEAT_SANDBOXED';
const SANDBOX_SKIP_REASON = 'seat sandbox: ps cannot start';
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const EXEC_SECRET_ENV = ['CLODEX_CLIENT_TOKEN', 'CLODEX_AGENT_CRED'];
const GLOB_RE = /[*?[]/;
const MAX_LINK_HOPS = 40;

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

function globRegex(p, tail = '(/.*)?') {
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
  return `#"^${out}${tail}$"`;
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

function lookup(p, fsImpl) {
  const names = [];
  let at = path.sep;
  let hops = 0;
  let todo = p.split(path.sep);
  while (todo.length) {
    const seg = todo.shift();
    if (!seg || seg === '.') continue;
    if (seg === '..') { at = path.dirname(at); continue; }
    const name = path.join(at, seg);
    let target = null;
    if (hops < MAX_LINK_HOPS) { try { target = fsImpl.readlinkSync(name); } catch {} }
    names.push({ name, link: target !== null });
    if (target === null) { at = name; continue; }
    hops++;
    if (path.isAbsolute(target)) at = path.sep;
    todo = [...target.split(path.sep), ...todo];
  }
  return { names, end: at };
}

function ancestorFilters(p, home, fsImpl) {
  const segs = expandHome(p, home).split(path.sep).filter(Boolean);
  const glob = segs.findIndex((s) => GLOB_RE.test(s));
  const fixed = glob === -1 ? segs : segs.slice(0, glob);
  const { names, end } = lookup(path.sep + fixed.join(path.sep), fsImpl);
  const out = names.filter((n) => glob !== -1 || n.link || n.name !== end).map((n) => `(literal ${quote(n.name)})`);
  for (let i = glob + 1; glob !== -1 && i < segs.length; i++) {
    out.push(`(regex ${globRegex(path.join(end, ...segs.slice(glob, i)), '')})`);
  }
  return out;
}

function checkDataDir(dataDir) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) throw new Error('no absolute data folder given');
}

function dataRules(dataDir, fsImpl) {
  const real = lookup(dataDir, fsImpl).end;
  const forms = [...new Set([dataDir, real])];
  const entries = [...DATA_WRITE_OPEN].flatMap((n) => forms.map((d) => path.join(d, n)));
  const targets = [...new Set([...DATA_WRITE_OPEN].map((n) => lookup(path.join(dataDir, n), fsImpl).end))].filter((t) => !entries.includes(t));
  const openable = targets.filter((t) => t !== path.sep && !`${real}${path.sep}`.startsWith(`${t}${path.sep}`));
  const list = (kind, ps) => ps.map((p) => `(${kind} ${quote(p)})`);
  return {
    lines: [
      `(deny file-write* ${forms.flatMap((p) => [...list('literal', [p]), ...list('subpath', [p])]).join(' ')})`,
      `(allow file-write* ${list('subpath', [...entries, ...openable]).join(' ')})`,
      `(deny file-write* ${list('literal', entries).join(' ')})`,
    ],
    held: list('literal', targets),
  };
}

function seatProfile({ denyRead = [], denyWrite = [], dataDir, home = os.homedir(), fsImpl = fs }) {
  checkDataDir(dataDir);
  const rule = (op, list) => {
    const filters = [...new Set(list.flatMap((p) => filtersFor(p, home, fsImpl)))];
    return filters.length ? `(deny ${op} ${filters.join(' ')})` : '';
  };
  const data = dataRules(dataDir, fsImpl);
  const open = [...DATA_WRITE_OPEN].map((n) => path.join(dataDir, n));
  const above = [...new Set([...[...denyRead, ...denyWrite, ...open].flatMap((p) => ancestorFilters(p, home, fsImpl)), ...data.held])];
  return ['(version 1)', '(allow default)', rule('file-read*', denyRead), ...data.lines, rule('file-write*', denyWrite),
    `(deny file-write-unlink file-write-create ${above.join(' ')})`].filter(Boolean).join('\n');
}

function makeOpenEntries(dataDir, fsImpl) {
  for (const n of DATA_WRITE_OPEN) {
    try { fsImpl.mkdirSync(path.join(dataDir, n), { recursive: true, mode: 0o700 }); } catch {}
  }
}

function seatWrapFor({ guard, dataDir, home = os.homedir(), platform = process.platform, fsImpl = fs, sandboxExec = SANDBOX_EXEC }) {
  const sandbox = guard && guard.sandbox;
  if (!sandbox || platform !== 'darwin') return null;
  checkDataDir(dataDir);
  makeOpenEntries(dataDir, fsImpl);
  const files = sandbox.filesystem || {};
  const profile = seatProfile({ denyRead: files.denyRead || [], denyWrite: files.denyWrite || [], dataDir, home, fsImpl });
  const envVars = sandbox.credentials && Array.isArray(sandbox.credentials.envVars) ? sandbox.credentials.envVars : [];
  const denied = envVars.filter((e) => e && e.mode === 'deny' && typeof e.name === 'string').map((e) => e.name);
  return { argv: [sandboxExec, '-p', profile], env: [...new Set([...denied, ...EXEC_SECRET_ENV])] };
}

module.exports = { seatWrapFor, seatProfile, ancestorFilters, SEAT_WRAP_ENV, SEAT_SANDBOX_ENV, SANDBOX_SKIP_REASON, SANDBOX_EXEC, EXEC_SECRET_ENV };
