'use strict';

const LINE_WINDOW_MS = 10000;
const SUSPEND_MS = 60000;
const WORK_MIN_MS = 100;
const SLOW_SPAN_MS = 500;

function monotonicMs() {
  return Number(process.hrtime.bigint()) / 1e6;
}

function createLoopWork({ now = monotonicMs } = {}) {
  const stack = [];
  const open = new Map();
  const closed = new Set();
  let top = null;

  function run(label, fn) {
    const frame = { at: now(), nestedMs: 0 };
    stack.push(frame);
    try {
      return fn();
    } finally {
      stack.pop();
      const ms = now() - frame.at;
      if (stack.length) stack[stack.length - 1].nestedMs += ms;
      const own = ms - frame.nestedMs;
      if (!top || own > top.ms) top = { label, ms: own };
    }
  }

  function span(label, log) {
    const at = now();
    let ended = false;
    open.set(label, (open.get(label) || 0) + 1);
    return () => {
      if (ended) return;
      ended = true;
      if (open.get(label) > 1) open.set(label, open.get(label) - 1);
      else open.delete(label);
      closed.add(label);
      const ms = Math.round(now() - at);
      if (ms > SLOW_SPAN_MS) { try { log.info('session', `${label} took ${ms} ms`); } catch {} }
    };
  }

  function take() {
    const parts = [];
    if (top && top.ms >= WORK_MIN_MS) parts.push(`work: ${top.label} ${Math.round(top.ms)} ms`);
    const flight = [...new Set([...open.keys(), ...closed])].sort();
    if (flight.length) parts.push(`in flight: ${flight.join(', ')}`);
    top = null;
    closed.clear();
    return parts.join('; ');
  }

  return { run, span, take };
}

const loopWork = createLoopWork();

function createLoopStall({
  log,
  work = loopWork,
  now = monotonicMs,
  wallNow = Date.now,
  setTimer = setInterval,
  clearTimer = clearInterval,
  intervalMs = 500,
  warnMs = 1000,
} = {}) {
  let timer = null;
  let last = 0;
  let stalls = 0;
  let longestMs = 0;
  let lastAt = null;
  let lastLineAt = null;
  let held = 0;
  let heldLongest = 0;
  let heldDoing = '';

  function tick() {
    if (timer === null) return;
    const t = now();
    const late = Math.round(t - last - intervalMs);
    last = t;
    const doing = work.take();
    if (late < warnMs) return;
    const endedAt = wallNow();
    stalls++;
    if (late > longestMs) longestMs = late;
    lastAt = endedAt;
    if (lastLineAt !== null && t - lastLineAt < LINE_WINDOW_MS) {
      held++;
      if (late > heldLongest) { heldLongest = late; heldDoing = doing; }
      return;
    }
    lastLineAt = t;
    const what = late > SUSPEND_MS ? 'blocked or suspended' : 'blocked';
    const more = held > 0 ? ` +${held} more, longest ${heldLongest} ms${heldDoing ? ` (${heldDoing})` : ''}` : '';
    held = 0;
    heldLongest = 0;
    heldDoing = '';
    try {
      log.warn('loop', `main process ${what} for ${late} ms (ended ${new Date(endedAt).toISOString()})${doing ? `; ${doing}` : ''}${more}`);
    } catch {}
  }

  function start() {
    if (timer !== null) return;
    last = now();
    timer = setTimer(tick, intervalMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer === null) return;
    const t = timer;
    timer = null;
    clearTimer(t);
  }

  function stats() {
    return { stalls, longestMs, lastAt };
  }

  return { start, stop, stats };
}

module.exports = { createLoopStall, createLoopWork, loopWork };
