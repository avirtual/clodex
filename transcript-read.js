'use strict';

const fs = require('fs');

const RECORD_CAP_BYTES = 8 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;
const NL = 10;

function readAt(files, fd, pos, len) {
  const buf = Buffer.alloc(len);
  let got = 0;
  while (got < len) {
    const n = files.readSync(fd, buf, got, len - got, pos + got);
    if (!n) break;
    got += n;
  }
  return got === len ? buf : buf.subarray(0, got);
}

function alignedStart(files, fd, from) {
  if (from <= 0) return { start: 0, partial: false };
  return { start: from, partial: readAt(files, fd, from - 1, 1)[0] !== NL };
}

function* recordsIn({ files = fs, fd, start = 0, end, partial = false, cap = RECORD_CAP_BYTES, chunk = CHUNK_BYTES }) {
  let pos = start;
  let parts = [];
  let held = 0;
  let recStart = start;
  let dropping = partial;
  let skipping = false;
  while (pos < end) {
    const want = Math.min(chunk, end - pos);
    const buf = readAt(files, fd, pos, want);
    if (buf.length < want) {
      yield { kind: 'truncated', offset: pos + buf.length };
      return;
    }
    let i = 0;
    while (i < buf.length) {
      const j = buf.indexOf(NL, i);
      const stop = j < 0 ? buf.length : j;
      if (!dropping && !skipping) {
        if (held + stop - i > cap) { skipping = true; parts = []; held = 0; }
        else if (stop > i) { parts.push(buf.subarray(i, stop)); held += stop - i; }
      }
      if (j < 0) break;
      const next = pos + j + 1;
      if (skipping) yield { kind: 'skipped', offset: recStart, bytes: next - recStart };
      else if (!dropping && held) yield { kind: 'record', offset: recStart, text: Buffer.concat(parts, held).toString('utf8') };
      parts = [];
      held = 0;
      dropping = false;
      skipping = false;
      recStart = next;
      i = j + 1;
    }
    pos += buf.length;
  }
  if (skipping) yield { kind: 'skipped', offset: recStart, bytes: end - recStart };
  else if (!dropping && held) yield { kind: 'record', offset: recStart, text: Buffer.concat(parts, held).toString('utf8') };
}

function openSnapshot(files, file) {
  let fd;
  try { fd = files.openSync(file, 'r'); } catch (e) {
    return { ok: false, reason: e && e.code === 'ENOENT' ? 'missing' : 'unreadable', code: (e && e.code) || 'EIO' };
  }
  try {
    const st = files.fstatSync(fd);
    if (!st.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'EISDIR' });
    return { ok: true, fd, size: st.size, ino: st.ino, mtimeMs: st.mtimeMs };
  } catch (e) {
    try { files.closeSync(fd); } catch {}
    return { ok: false, reason: 'unreadable', code: (e && e.code) || 'EIO' };
  }
}

function replacedSince(files, file, snap) {
  try { return files.statSync(file).ino !== snap.ino; } catch { return true; }
}

const FINGERPRINT_BYTES = 64;

function fingerprintBefore(files, fd, offset) {
  const len = Math.min(offset, FINGERPRINT_BYTES);
  return readAt(files, fd, offset - len, len);
}

function appendedSince(files, snap, prev) {
  if (!prev || prev.ino !== snap.ino || prev.size >= snap.size || !Buffer.isBuffer(prev.print)) return false;
  return fingerprintBefore(files, snap.fd, prev.offset).equals(prev.print);
}

module.exports = { RECORD_CAP_BYTES, CHUNK_BYTES, FINGERPRINT_BYTES, readAt, alignedStart, recordsIn, openSnapshot, replacedSince, fingerprintBefore, appendedSince };
