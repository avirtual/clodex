'use strict';

const fs = require('fs');
const path = require('path');
const { atomicWriteFileSync } = require('./fs-util');

const AUTO_CLEAR_AGES = ['180d', '90d', '30d', '7d'];
const DEFAULT_CLEAR_AGE = '30d';
const AUTO_CLEAR_FIRST_TICK_MS = 5 * 60 * 1000;
const AUTO_CLEAR_TICK_MS = 60 * 60 * 1000;
const AUTO_CLEAR_MIN_GAP_MS = 24 * 60 * 60 * 1000;
const AUTO_CLEAR_PRUNE_TIMEOUT_MS = 30 * 60 * 1000;

function sanitizeAutoClear(v) { return v !== false; }
function sanitizeClearAge(v) { return AUTO_CLEAR_AGES.includes(v) ? v : DEFAULT_CLEAR_AGE; }

function autoClearStateFile(userDataPath) {
  return path.join(userDataPath, 'wirescope', 'auto-clear.json');
}

function emptyState() {
  return { lastSuccessAt: null, lastAttemptAt: null, age: null, filesDeleted: null, bytesReclaimed: null, error: null };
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
    };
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
      const age = sanitizeClearAge(settings.wirescopeClearAge);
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
        const r = await ProxyClient.prune(base, { olderThan: age, tier: 'receipts', scope: 'all' }, AUTO_CLEAR_PRUNE_TIMEOUT_MS);
        if (!r || r.status !== 200 || !r.json || r.json.ok === false) {
          error = (r && r.json && r.json.error) || `proxy returned ${r && r.status}`;
        } else {
          data = r.json;
        }
      } catch (e) {
        error = String((e && e.message) || e);
      }
      const endedAt = now();
      if (error) {
        writeState({ ...prev, lastAttemptAt: startedAt, error });
        log.warn('wirescope', `auto clear failed: age ${age}, ${error}`);
        return { ran: true, ok: false, error };
      }
      const filesDeleted = Number(data.files_deleted) || 0;
      const bytesReclaimed = Number(data.bytes_reclaimed) || 0;
      writeState({ lastSuccessAt: endedAt, lastAttemptAt: startedAt, age, filesDeleted, bytesReclaimed, error: null });
      log.info('wirescope', `auto clear: age ${age}, ${filesDeleted} files, ${bytesReclaimed} bytes, ${endedAt - startedAt} ms`);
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
      clearAge: sanitizeClearAge(settings.wirescopeClearAge),
      skipped,
      ...readState(),
    };
  }

  return { start, stop, tick, status, readState };
}

module.exports = {
  createWirescopeAutoClear, buildAutoClearDeps, autoClearStateFile,
  sanitizeAutoClear, sanitizeClearAge,
  AUTO_CLEAR_AGES, DEFAULT_CLEAR_AGE, AUTO_CLEAR_FIRST_TICK_MS, AUTO_CLEAR_TICK_MS,
  AUTO_CLEAR_MIN_GAP_MS, AUTO_CLEAR_PRUNE_TIMEOUT_MS,
};
