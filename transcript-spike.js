'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { RECORD_CAP, recordsOf } = require('./transcript-records');
const { readAt } = require('./transcript-read');

const MAX_ENTRIES = RECORD_CAP;

function parseTranscript(text, max = MAX_ENTRIES) {
  return recordsOf(text, max).records;
}

const CHANGE_DEBOUNCE_MS = 100;

const TAIL_BYTES = 8 * 1024 * 1024;
const NL = 10;
const LOGGED_REASONS = new Set(['unavailable', 'unreadable']);

function targetNotCreated(link) {
  let target;
  try { target = path.resolve(path.dirname(link), fs.readlinkSync(link)); } catch { return false; }
  try { fs.lstatSync(target); return false; } catch (e) { return e.code === 'ENOENT'; }
}

function createTranscriptSpikeReader({ linkPathFor, started = () => true, watch = fs.watch, onChange = null, setTimer = setTimeout, clearTimer = clearTimeout, files = fs, log = null, tailBytes = TAIL_BYTES }) {
  const cache = new Map();
  const reported = new Map();
  let nextRev = 0;

  function drop(name) {
    const c = cache.get(name);
    if (c && c.watcher) { try { c.watcher.close(); } catch {} }
    if (c && c.changeTimer) { clearTimer(c.changeTimer); c.changeTimer = null; }
    cache.delete(name);
  }

  function changed(name, c) {
    c.dirty = true;
    if (!onChange || c.changeTimer || cache.get(name) !== c) return;
    c.changeTimer = setTimer(() => {
      c.changeTimer = null;
      if (cache.get(name) === c) onChange(name);
    }, CHANGE_DEBOUNCE_MS);
  }

  function fail(name, res) {
    const seen = reported.get(name) || new Set();
    if (LOGGED_REASONS.has(res.reason) && !seen.has(res.reason)) {
      seen.add(res.reason);
      reported.set(name, seen);
      if (log) log.warn('transcript', `${name}: transcript ${res.reason}${res.code ? ` (${res.code})` : ''}`);
    }
    return res;
  }

  function watchFor(name, c) {
    if (c.watcher) { try { c.watcher.close(); } catch {} }
    c.watcher = null;
    try {
      c.watcher = watch(c.path, () => changed(name, c));
      if (c.watcher && typeof c.watcher.on === 'function') c.watcher.on('error', () => changed(name, c));
    } catch {}
  }

  function restart(c, fd, size) {
    c.offset = Math.max(0, size - tailBytes);
    c.skip = c.offset > 0 && readAt(files, fd, c.offset - 1, 1)[0] !== NL ? c.offset - 1 : null;
    c.tail = true;
    c.lines = [];
    c.sizes = [];
    c.bytes = 0;
  }

  function advance(name, c, fd, size) {
    let added = false;
    while (c.offset < size) {
      const buf = readAt(files, fd, c.offset, Math.min(tailBytes, size - c.offset));
      if (!buf.length) break;
      const end = c.offset + buf.length;
      let start = 0;
      if (c.skip !== null) {
        const nl = buf.indexOf(NL);
        if (nl < 0) { c.offset = end; continue; }
        const run = c.offset + nl - c.skip;
        if (run >= tailBytes && log) log.warn('transcript', `${name}: skipped a transcript record of ${c.tail ? 'at least ' : ''}${run} bytes, over the ${tailBytes}-byte read bound`);
        c.skip = null;
        start = nl + 1;
      }
      c.tail = false;
      const last = buf.lastIndexOf(NL);
      if (last < start) {
        if (start === 0 && buf.length >= tailBytes) { c.skip = c.offset; c.offset = end; continue; }
        c.offset += start;
      } else {
        for (let i = start; i <= last;) {
          const j = buf.indexOf(NL, i);
          if (j > i) { c.lines.push(buf.toString('utf8', i, j)); c.sizes.push(j - i + 1); c.bytes += j - i + 1; }
          i = j + 1;
        }
        added = true;
        c.offset += last + 1;
      }
      if (end >= size) break;
    }
    let cut = 0;
    while (c.bytes > tailBytes && cut < c.sizes.length) c.bytes -= c.sizes[cut++];
    if (cut) { c.lines.splice(0, cut); c.sizes.splice(0, cut); }
    return added;
  }

  function pull(name) {
    let real;
    const link = linkPathFor(name);
    try { real = fs.realpathSync(link); } catch {
      drop(name);
      return fail(name, { ok: false, reason: !started(name) && targetNotCreated(link) ? 'not-started' : 'unavailable' });
    }
    let c = cache.get(name);
    if (c && c.path !== real) { drop(name); c = null; }
    if (!c) {
      c = { path: real, rev: nextRev, dirty: true, ino: null, size: -1, mtime: null, offset: 0, skip: null, tail: false, lines: [], sizes: [], bytes: 0, epoch: 0, records: [], watcher: null, changeTimer: null };
      watchFor(name, c);
      cache.set(name, c);
    }
    if (c.dirty || !c.watcher) {
      let fd = null;
      let fresh = false;
      try {
        fd = files.openSync(real, 'r');
        const st = files.fstatSync(fd);
        if (!st.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'EISDIR' });
        const replaced = c.ino !== null && c.ino !== st.ino;
        if (replaced) watchFor(name, c);
        if (c.ino === null || replaced || st.size < c.size || (st.size === c.size && st.mtimeMs !== c.mtime) || st.size - c.offset > tailBytes) {
          if (replaced || st.size < c.size) c.epoch++;
          restart(c, fd, st.size);
          fresh = true;
        }
        c.ino = st.ino;
        c.size = st.size;
        c.mtime = st.mtimeMs;
        if (advance(name, c, fd, st.size)) fresh = true;
      } catch (e) {
        drop(name);
        return fail(name, { ok: false, reason: 'unreadable', code: (e && e.code) || 'EIO' });
      } finally {
        if (fd !== null) { try { files.closeSync(fd); } catch {} }
      }
      c.dirty = false;
      if (fresh) {
        c.records = parseTranscript(c.lines.join('\n'));
        c.rev = ++nextRev;
      }
    }
    reported.delete(name);
    return { ok: true, rev: c.rev, records: c.records, source: `${crypto.createHash('sha1').update(real).digest('hex').slice(0, 16)}:${c.epoch}` };
  }

  function repoint(name) {
    const c = cache.get(name);
    if (!c) return;
    let real = null;
    try { real = fs.realpathSync(linkPathFor(name)); } catch {}
    if (real === c.path) return;
    drop(name);
    if (real !== null && pull(name).ok) changed(name, cache.get(name));
  }

  function dispose() { for (const name of [...cache.keys()]) drop(name); reported.clear(); }

  return { pull, drop, repoint, dispose };
}

module.exports = { MAX_ENTRIES, CHANGE_DEBOUNCE_MS, TAIL_BYTES, parseTranscript, createTranscriptSpikeReader };
