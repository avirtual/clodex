'use strict';

const path = require('path');

const FIRST_LINE_CHUNK = 64 * 1024;
const FIRST_LINE_CAP = 1024 * 1024;
const META_CHUNK = 1024 * 1024;
const META_CACHE_MAX = 512;
const NL = 0x0a;

function readFirstLine(fs, p, opts = {}) {
  const chunk = opts.chunkSize || FIRST_LINE_CHUNK;
  const cap = opts.cap || FIRST_LINE_CAP;
  let fd;
  try { fd = fs.openSync(p, 'r'); } catch { return null; }
  try {
    const parts = [];
    let total = 0;
    while (total < cap) {
      const buf = Buffer.alloc(Math.min(chunk, cap - total));
      const n = fs.readSync(fd, buf, 0, buf.length, total);
      if (n <= 0) return Buffer.concat(parts).toString('utf8');
      const got = buf.subarray(0, n);
      const nl = got.indexOf(NL);
      if (nl !== -1) {
        parts.push(got.subarray(0, nl));
        return Buffer.concat(parts).toString('utf8');
      }
      parts.push(got);
      total += n;
    }
    return null;
  } catch {
    return null;
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
}

function lineTimestamp(text) {
  try { return JSON.parse(text).timestamp || null; } catch { return null; }
}

function freshState() {
  return { first: null, last: null, title: null, turns: 0 };
}

function applyForward(state, line) {
  if (!state.first) state.first = lineTimestamp(line.toString('utf8'));
  if (line.indexOf('"type":"ai-title"') !== -1) {
    let t = null;
    try { t = JSON.parse(line.toString('utf8')).aiTitle || null; } catch {}
    if (t) state.title = t;
  }
  if (line.indexOf('"type":"user"') === -1) return;
  if (line.indexOf('"tool_result"') === -1) { state.turns++; return; }
  let content;
  try { content = JSON.parse(line.toString('utf8')).message?.content; } catch { return; }
  if (Array.isArray(content) && content.length && content.every((b) => b && b.type === 'tool_result')) return;
  state.turns++;
}

function applyLastBackward(state, lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lineTimestamp(lines[i].toString('utf8'));
    if (t) { state.last = t; return; }
  }
}

function resultOf(state) {
  if (!state.first && !state.last && !state.title) return null;
  return { title: state.title, first: state.first, last: state.last, turns: state.turns };
}

function scanFrom(fs, fd, state, start, end, chunkSize) {
  const buf = Buffer.alloc(chunkSize);
  let pos = start;
  let offset = start;
  let pending = [];
  while (pos < end) {
    const n = fs.readSync(fd, buf, 0, Math.min(chunkSize, end - pos), pos);
    if (n <= 0) break;
    pos += n;
    const got = buf.subarray(0, n);
    const lines = [];
    let from = 0;
    for (let nl = got.indexOf(NL); nl !== -1; nl = got.indexOf(NL, from)) {
      const piece = got.subarray(from, nl);
      const line = pending.length ? Buffer.concat([...pending, piece]) : piece;
      pending = [];
      applyForward(state, line);
      lines.push(line);
      from = nl + 1;
      offset = pos - n + from;
    }
    applyLastBackward(state, lines);
    if (from < n) pending.push(Buffer.from(got.subarray(from)));
  }
  return { offset, tail: pending.length ? Buffer.concat(pending) : null };
}

function createSessionMetaReader({ fs, chunkSize = META_CHUNK, maxEntries = META_CACHE_MAX }) {
  const cache = new Map();

  function remember(key, entry) {
    cache.delete(key);
    cache.set(key, entry);
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
  }

  function copy(result) {
    return result ? { ...result } : null;
  }

  return function readSessionMeta(file) {
    const key = path.resolve(file);
    let st;
    try { st = fs.statSync(key); } catch { cache.delete(key); return null; }
    const prev = cache.get(key);
    if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs) {
      remember(key, prev);
      return copy(prev.result);
    }
    const resume = prev && st.size > prev.size;
    const state = resume ? { ...prev.state } : freshState();
    const start = resume ? prev.offset : 0;
    let fd;
    try { fd = fs.openSync(key, 'r'); } catch { cache.delete(key); return null; }
    let scanned;
    try { scanned = scanFrom(fs, fd, state, start, st.size, chunkSize); } catch { cache.delete(key); return null; } finally {
      try { fs.closeSync(fd); } catch {}
    }
    const view = { ...state };
    if (scanned.tail) {
      applyForward(view, scanned.tail);
      applyLastBackward(view, [scanned.tail]);
    }
    const result = resultOf(view);
    remember(key, { size: st.size, mtimeMs: st.mtimeMs, offset: scanned.offset, state, result });
    return copy(result);
  };
}

module.exports = { readFirstLine, createSessionMetaReader, FIRST_LINE_CHUNK, FIRST_LINE_CAP };
