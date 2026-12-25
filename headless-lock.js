'use strict';

const nodeFs = require('node:fs');
const { execFileSync } = require('node:child_process');

const PS_TIMEOUT_MS = 2000;
const BOOT_ID_FILE = '/proc/sys/kernel/random/boot_id';
const UTC_PREFIX = 'utc:';

function parseStatStartTime(line) {
  const s = String(line || '');
  const close = s.lastIndexOf(')');
  if (close < 0) return null;
  const fields = s.slice(close + 1).trim().split(/\s+/);
  const start = fields[19];
  return start && /^\d+$/.test(start) ? start : null;
}

function psEnv() {
  return { ...process.env, LC_ALL: 'C', TZ: 'UTC' };
}

function runPs(args, env = psEnv()) {
  return execFileSync('ps', args, {
    encoding: 'utf8',
    timeout: PS_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'ignore'],
    env,
  });
}

function nonEmpty(s) {
  const t = String(s == null ? '' : s).trim();
  return t || null;
}

function processIdentity(pid, { platform = process.platform, readFile = (p) => nodeFs.readFileSync(p, 'utf8'), run = runPs } = {}) {
  try {
    if (platform === 'linux') {
      const boot = nonEmpty(readFile(BOOT_ID_FILE));
      const start = parseStatStartTime(readFile(`/proc/${pid}/stat`));
      return boot && start ? `${boot}:${start}` : null;
    }
    const start = nonEmpty(run(['-o', 'lstart=', '-p', String(pid)], psEnv()));
    return start ? `${UTC_PREFIX}${start}` : null;
  } catch {
    return null;
  }
}

function usableIdentity(recorded, platform = process.platform) {
  const id = nonEmpty(recorded);
  return id && (platform === 'linux') !== id.startsWith(UTC_PREFIX) ? id : null;
}

function processCmdline(pid, { platform = process.platform, readFile = (p) => nodeFs.readFileSync(p, 'utf8'), run = runPs } = {}) {
  try {
    if (platform === 'linux') return nonEmpty(String(readFile(`/proc/${pid}/cmdline`)).split('\0').join(' '));
    return nonEmpty(run(['-o', 'args=', '-p', String(pid)]));
  } catch {
    return null;
  }
}

function parseLock(text) {
  const lines = String(text).trim().split(/\r?\n/);
  const n = parseInt(lines[0], 10);
  if (!Number.isInteger(n) || n <= 0) return null;
  const id = lines.length > 1 ? lines[1].trim() : '';
  return id ? { pid: n, id, legacy: false } : { pid: n, id: null, legacy: true };
}

function formatLock(pid, id) {
  return typeof id === 'string' && id && !/[\r\n]/.test(id) ? `${pid}\n${id}` : String(pid);
}

function probeSignal0(pid) {
  process.kill(pid, 0);
}

function isAlive(pid, probe) {
  try { probe(pid); return true; } catch (e) { return e.code === 'EPERM'; }
}

function lockDeps(opts) {
  const platform = opts.platform || process.platform;
  return {
    fs: opts.fs || nodeFs,
    file: opts.file,
    platform,
    ownPid: opts.ownPid == null ? process.pid : opts.ownPid,
    probe: opts.probe || probeSignal0,
    identity: opts.identity || ((pid) => processIdentity(pid, { platform })),
    cmdline: opts.cmdline || ((pid) => processCmdline(pid, { platform })),
  };
}

function decide(rec, d) {
  if (!rec || rec.pid === d.ownPid) return { action: 'take', reason: null };
  if (!isAlive(rec.pid, d.probe)) return { action: 'take', reason: 'dead', pid: rec.pid };
  const id = rec.legacy ? null : usableIdentity(rec.id, d.platform);
  if (!id) {
    const cmd = d.cmdline(rec.pid);
    if (cmd && !cmd.includes('headless-main')) return { action: 'take', reason: 'reused', pid: rec.pid };
    return { action: 'refuse', pid: rec.pid };
  }
  const now = d.identity(rec.pid);
  if (now && now !== id) return { action: 'take', reason: 'reused', pid: rec.pid };
  return { action: 'refuse', pid: rec.pid };
}

function acquireLock(opts) {
  const d = lockDeps(opts);
  let rec = null;
  try { rec = parseLock(d.fs.readFileSync(d.file, 'utf8')); } catch {}
  const verdict = decide(rec, d);
  if (verdict.action === 'take') {
    d.fs.writeFileSync(d.file, formatLock(d.ownPid, d.identity(d.ownPid)));
  }
  return verdict;
}

function liveHolder(opts) {
  const d = lockDeps(opts);
  let rec = null;
  try { rec = parseLock(d.fs.readFileSync(d.file, 'utf8')); } catch {}
  const id = rec && !rec.legacy ? usableIdentity(rec.id, d.platform) : null;
  return id && d.identity(rec.pid) === id ? rec.pid : null;
}

function releaseLock(opts) {
  const d = lockDeps(opts);
  try {
    const rec = parseLock(d.fs.readFileSync(d.file, 'utf8'));
    if (rec && rec.pid === d.ownPid) d.fs.unlinkSync(d.file);
  } catch {}
}

module.exports = { acquireLock, liveHolder, releaseLock, parseLock, formatLock, parseStatStartTime, processIdentity, processCmdline, usableIdentity };
