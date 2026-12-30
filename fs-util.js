// Filesystem primitives shared across the main process: directory creation,
// crash-safe writes, and forgiving JSON reads. Pure Node (fs/path) — no
// Electron, no main.js module state — so every JSON store can route its
// durability through one audited choke point and be unit-tested against a
// temp dir.
// Seam: plain named functions taking explicit paths.
// Gotcha: atomicWriteFileSync fsyncs BOTH the temp file and the parent dir —
// the rename only becomes durable once the directory entry is flushed.

const path = require('path');
const fs = require('fs');

function ensureDir(dir, mode = 0o700) {
  fs.mkdirSync(dir, { recursive: true, mode });
}

function writeAllSync(fd, data, label) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  let written = 0;
  while (written < buf.length) {
    const n = fs.writeSync(fd, buf, written, buf.length - written);
    if (!(n > 0)) {
      const err = new Error(`short write: ${written}/${buf.length} bytes to ${label}`);
      err.code = 'ENOSPC';
      throw err;
    }
    written += n;
  }
  return written;
}

// Crash-safe file write: same-dir temp → fsync contents → atomic rename →
// fsync the parent dir. A power loss or interrupted write leaves the previous
// file fully intact (rename is atomic on one volume); the fsyncs make the
// bytes — and the rename itself — durable, not just the name swap. All JSON
// stores route through this so a torn write can never truncate a whole store.
function atomicWriteFileSync(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}`);
  let fd;
  try {
    fd = fs.openSync(tmp, 'w', 0o600);
    writeAllSync(fd, data, tmp);
    fs.fsyncSync(fd);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
  try {
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  fsyncDir(dir);
}

// fsync the directory so the rename survives a crash, not just the contents.
function fsyncDir(dir) {
  let dfd;
  try {
    dfd = fs.openSync(dir, 'r');
    fs.fsyncSync(dfd);
  } catch {} finally {
    if (dfd !== undefined) { try { fs.closeSync(dfd); } catch {} }
  }
}

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function lineBreakOwed(file, io = fs) {
  let fd;
  try {
    fd = io.openSync(file, 'r');
    const { size } = io.fstatSync(fd);
    if (!size) return '';
    const last = Buffer.alloc(1);
    io.readSync(fd, last, 0, 1, size - 1);
    return last[0] === 0x0a ? '' : '\n';
  } catch {
    return '';
  } finally {
    if (fd !== undefined) { try { io.closeSync(fd); } catch {} }
  }
}

function createLogRotation({ file, limit }) {
  let size = null;
  function start() {
    try {
      size = fs.statSync(file).size;
      if (size > limit) {
        fs.renameSync(file, `${file}.1`);
        size = 0;
      }
    } catch { size = 0; }
  }
  function wrote(text) {
    if (size === null) return;
    size += Buffer.byteLength(text);
    if (size > limit) start();
  }
  return { start, wrote };
}

module.exports = { ensureDir, atomicWriteFileSync, fsyncDir, writeAllSync, readJsonSafe, lineBreakOwed, createLogRotation };
