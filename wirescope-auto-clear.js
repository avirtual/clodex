'use strict';

const fs = require('fs');
const path = require('path');
const { atomicWriteFileSync } = require('./fs-util');

const AUTO_CLEAR_AGES = ['180d', '90d', '30d', '7d'];
const DEFAULT_CLEAR_AGE = '7d';
const SESSION_AGES = ['never', '365d', '180d', '90d'];
const DEFAULT_SESSION_AGE = '90d';
const AUTO_CLEAR_FIRST_TICK_MS = 5 * 60 * 1000;
const AUTO_CLEAR_TICK_MS = 60 * 60 * 1000;
const AUTO_CLEAR_MIN_GAP_MS = 24 * 60 * 60 * 1000;
const AUTO_CLEAR_PRUNE_TIMEOUT_MS = 30 * 60 * 1000;

function sanitizeAutoClear(v) { return v !== false; }
function sanitizeClearAge(v) { return AUTO_CLEAR_AGES.includes(v) ? v : DEFAULT_CLEAR_AGE; }
function bodyAgeFromRaw(raw) {
  if (raw?.wirescopeBodyAge === undefined && ['180d', '90d', '7d'].includes(raw?.wirescopeClearAge)) return raw.wirescopeClearAge;
  return sanitizeClearAge(raw?.wirescopeBodyAge);
}
function sanitizeSessionAge(v) { return SESSION_AGES.includes(v) ? v : DEFAULT_SESSION_AGE; }

function autoClearStateFile(userDataPath) {
  return path.join(userDataPath, 'wirescope', 'auto-clear.json');
}

function emptyState() {
  return {
    lastSuccessAt: null, lastAttemptAt: null, age: null, filesDeleted: null, bytesReclaimed: null, error: null,
    sessionAge: null, sessionsRemoved: null, sessionBytesReclaimed: null, sessionError: null,
  };
}

function finiteOrNull(v) { return Number.isFinite(v) ? v : null; }

function canonicalDir(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

function sameDir(a, b) { return canonicalDir(a) === canonicalDir(b); }

function buildAutoClearDeps({ log, ProxyClient, getUiSettings, baseUrl, isManaged, logDir, userDataPath }) {
  return { log, ProxyClient, getUiSettings, baseUrl, isManaged, logDir, stateFile: autoClearStateFile(userDataPath) };
}

function unrefTimer(fn, ms) {
  const h = setTimeout(fn, ms);
  if (h && h.unref) h.unref();
  return h;
}

function createWirescopeAutoClear({
  log, ProxyClient, getUiSettings, baseUrl, isManaged, logDir, stateFile,
  now = Date.now, setTimer = unrefTimer, clearTimer = clearTimeout,
  writeFile = atomicWriteFileSync,
}) {
  let inFlight = false;
  let skipped = null;
  let timer = null;
  let stopped = false;

  function readState() {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return emptyState(); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyState();
    return {
      lastSuccessAt: finiteOrNull(raw.lastSuccessAt),
      lastAttemptAt: finiteOrNull(raw.lastAttemptAt),
      age: AUTO_CLEAR_AGES.includes(raw.age) ? raw.age : null,
      filesDeleted: finiteOrNull(raw.filesDeleted),
      bytesReclaimed: finiteOrNull(raw.bytesReclaimed),
      error: typeof raw.error === 'string' && raw.error ? raw.error : null,
      sessionAge: SESSION_AGES.includes(raw.sessionAge) ? raw.sessionAge : null,
      sessionsRemoved: finiteOrNull(raw.sessionsRemoved),
      sessionBytesReclaimed: finiteOrNull(raw.sessionBytesReclaimed),
      sessionError: typeof raw.sessionError === 'string' && raw.sessionError ? raw.sessionError : null,
    };
  }

  async function prunePass(base, args) {
    try {
      const r = await ProxyClient.prune(base, args, AUTO_CLEAR_PRUNE_TIMEOUT_MS);
      if (!r || r.status !== 200 || !r.json || r.json.ok === false) {
        return { error: (r && r.json && r.json.error) || `proxy returned ${r && r.status}`, data: null };
      }
      return { error: null, data: r.json };
    } catch (e) {
      return { error: String((e && e.message) || e), data: null };
    }
  }

  function writeState(state) {
    try { writeFile(stateFile, JSON.stringify(state, null, 2)); } catch (e) {
      log.warn('wirescope', `auto clear: state not written: ${(e && e.message) || e}`);
    }
  }

  async function proxyLogDir(base) {
    const r = await ProxyClient.pruneInfo(base, AUTO_CLEAR_PRUNE_TIMEOUT_MS);
    if (!r || r.status !== 200 || !r.json || r.json.ok === false) {
      throw new Error((r && r.json && r.json.error) || `proxy returned ${r && r.status}`);
    }
    return typeof r.json.log_dir === 'string' && r.json.log_dir ? r.json.log_dir : null;
  }

  async function tick() {
    const settings = getUiSettings().get() || {};
    if (!sanitizeAutoClear(settings.wirescopeAutoClear)) return { ran: false, reason: 'off' };
    if (inFlight) return { ran: false, reason: 'in-flight' };
    const prev = readState();
    if (prev.lastSuccessAt !== null && now() - prev.lastSuccessAt < AUTO_CLEAR_MIN_GAP_MS) {
      return { ran: false, reason: 'not-due' };
    }
    inFlight = true;
    try {
      const base = baseUrl();
      let reachable = null;
      try { reachable = await ProxyClient.probe(base); } catch { reachable = null; }
      if (!reachable) return { ran: false, reason: 'unreachable' };
      let managed = false;
      try { managed = (await isManaged()) === true; } catch { managed = false; }
      if (!managed) { skipped = 'external'; return { ran: false, reason: 'external' }; }
      const age = sanitizeClearAge(settings.wirescopeBodyAge);
      const sessionAge = sanitizeSessionAge(settings.wirescopeSessionAge);
      const startedAt = now();
      let error = null;
      let data = null;
      try {
        const reported = await proxyLogDir(base);
        if (reported !== null && !sameDir(reported, logDir())) {
          skipped = 'foreign-log-dir';
          return { ran: false, reason: 'foreign-log-dir' };
        }
        skipped = null;
        ({ error, data } = await prunePass(base, { olderThan: age, tier: 'receipts', scope: 'all' }));
      } catch (e) {
        error = String((e && e.message) || e);
      }
      if (error) {
        writeState({ ...prev, lastAttemptAt: startedAt, error });
        log.warn('wirescope', `auto clear failed: bodies age ${age}, ${error}; sessions not attempted`);
        return { ran: true, ok: false, error };
      }
      const filesDeleted = Number(data.files_deleted) || 0;
      const bytesReclaimed = Number(data.bytes_reclaimed) || 0;
      let sessionError = null;
      let sessionsRemoved = null;
      let sessionBytesReclaimed = null;
      if (sessionAge !== 'never') {
        const s = await prunePass(base, { olderThan: sessionAge, tier: 'full', scope: 'sessions' });
        sessionError = s.error;
        if (!s.error) {
          sessionsRemoved = Number(s.data.sessions_pruned) || 0;
          sessionBytesReclaimed = Number(s.data.bytes_reclaimed) || 0;
        }
      }
      const endedAt = now();
      const body = { lastAttemptAt: startedAt, age, filesDeleted, bytesReclaimed, error: null, sessionAge, sessionsRemoved, sessionBytesReclaimed, sessionError };
      const bodyLine = `bodies age ${age}, ${filesDeleted} files, ${bytesReclaimed} bytes`;
      if (sessionError) {
        writeState({ ...body, lastSuccessAt: prev.lastSuccessAt });
        log.warn('wirescope', `auto clear failed: ${bodyLine}; sessions age ${sessionAge}, ${sessionError}`);
        return { ran: true, ok: false, error: sessionError };
      }
      const sessionLine = sessionAge === 'never'
        ? 'sessions never'
        : `sessions age ${sessionAge}, ${sessionsRemoved} sessions, ${sessionBytesReclaimed} bytes`;
      writeState({ lastSuccessAt: endedAt, ...body });
      log.info('wirescope', `auto clear: ${bodyLine}; ${sessionLine}; ${endedAt - startedAt} ms`);
      return { ran: true, ok: true };
    } finally {
      inFlight = false;
    }
  }

  function schedule(ms) {
    if (stopped) return;
    timer = setTimer(() => {
      schedule(AUTO_CLEAR_TICK_MS);
      tick().catch((e) => { log.warn('wirescope', `auto clear tick failed: ${(e && e.message) || e}`); });
    }, ms);
  }

  function start() {
    if (timer !== null) return;
    stopped = false;
    schedule(AUTO_CLEAR_FIRST_TICK_MS);
  }

  function stop() {
    stopped = true;
    if (timer !== null) { try { clearTimer(timer); } catch {} }
    timer = null;
  }

  function status() {
    const settings = getUiSettings().get() || {};
    return {
      enabled: sanitizeAutoClear(settings.wirescopeAutoClear),
      clearAge: sanitizeClearAge(settings.wirescopeBodyAge),
      sessionAge: sanitizeSessionAge(settings.wirescopeSessionAge),
      skipped,
      ...readState(),
    };
  }

  return { start, stop, tick, status, readState };
}

module.exports = {
  createWirescopeAutoClear, buildAutoClearDeps, autoClearStateFile,
  sanitizeAutoClear, sanitizeClearAge, bodyAgeFromRaw, sanitizeSessionAge, SESSION_AGES, DEFAULT_SESSION_AGE,
  AUTO_CLEAR_AGES, DEFAULT_CLEAR_AGE, AUTO_CLEAR_FIRST_TICK_MS, AUTO_CLEAR_TICK_MS,
  AUTO_CLEAR_MIN_GAP_MS, AUTO_CLEAR_PRUNE_TIMEOUT_MS,
};
