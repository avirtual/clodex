'use strict';

const FIRE_GRACE_MS = 60_000;
const HELD_CAP_MS = 45 * 60_000;
const ENDINGS = new Set(['dropped', 'cancelled', 'requester-gone', 'relaunch-failed']);

function createHostHold({
  now = () => Date.now(), setTimer, clearTimer, getUiSettings = null, log = null, onRelease = null,
  fireGraceMs = FIRE_GRACE_MS,
} = {}) {
  let phase = 'OPEN';
  let since = 0;
  let requesters = [];
  let grace = null;
  let keys = new Map();

  function store() {
    try { return getUiSettings ? getUiSettings() : null; } catch { return null; }
  }

  function freeAt() {
    const s = store();
    let v = 0;
    try { v = s ? Number((s.get() || {}).hostHoldFreeAt) : 0; } catch { v = 0; }
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  function info(msg) { if (log) { try { log.info('restart', msg); } catch {} } }

  function active() { return phase === 'HOLDING' || phase === 'FIRING'; }

  function held(source, key) {
    if (!active()) return false;
    if (!keys.has(source)) keys.set(source, new Set());
    if (key != null) keys.get(source).add(String(key));
    return true;
  }

  function state() {
    const counts = {};
    for (const [k, set] of keys) counts[k] = set.size;
    return { phase, since: active() ? since : 0, freeAt: freeAt(), requesters: active() ? [...requesters] : [], counts };
  }

  function stopGrace() {
    if (grace !== null) { try { clearTimer(grace); } catch {} grace = null; }
  }

  function release(reason) {
    stopGrace();
    const t = now();
    const up = Math.max(0, t - since);
    phase = 'OPEN';
    since = 0;
    requesters = [];
    keys = new Map();
    const s = store();
    if (s) { try { s.set({ hostHoldFreeAt: t + up }); } catch (e) { if (log) { try { log.error('restart', `host hold cooldown write failed: ${e.message}`); } catch {} } } }
    info(`host hold released (${reason}) after ${Math.round(up / 1000)}s — cannot hold again before ${new Date(t + up).toISOString()}`);
    if (onRelease) { try { onRelease(reason); } catch (e) { if (log) { try { log.error('restart', `host hold release failed: ${e.message}`); } catch {} } } }
  }

  function onWaitEvent(ev) {
    const p = ev && ev.phase;
    if (!p) return;
    if (p === 'armed') {
      if (phase !== 'OPEN') return;
      const t = now();
      const free = freeAt();
      if (t < free) {
        phase = 'UNHELD';
        info(`restart wait not holding new ticket work: cooldown until ${new Date(free).toISOString()}`);
        return;
      }
      phase = 'HOLDING';
      since = t;
      requesters = Array.isArray(ev.requesters) ? ev.requesters.filter(Boolean) : [];
      info('host hold engaged: new ticket work waits for the restart');
      return;
    }
    if (p === 'waiting') {
      if (phase === 'HOLDING' && Array.isArray(ev.requesters)) requesters = ev.requesters.filter(Boolean);
      return;
    }
    if (p === 'fired') {
      if (phase === 'UNHELD') { phase = 'OPEN'; return; }
      if (phase !== 'HOLDING') return;
      phase = 'FIRING';
      grace = setTimer(() => { grace = null; if (phase === 'FIRING') release('relaunch-failed'); }, fireGraceMs);
      return;
    }
    if (ENDINGS.has(p)) {
      if (phase === 'UNHELD') { phase = 'OPEN'; return; }
      if (active()) release(p);
    }
  }

  return { active, held, state, onWaitEvent };
}

module.exports = { createHostHold, FIRE_GRACE_MS, HELD_CAP_MS };
