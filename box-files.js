'use strict';

const fs = require('fs');
const path = require('path');

const BOX_JSON_MAX = 1024 * 1024;
const BOX_TEXT_PLACEHOLDER = '?';
const BOX_TOKEN_RE = /^[A-Za-z0-9._+-]{1,64}$/;
const BOX_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})$/;

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw e;
  }
}

function describe(st) {
  return st.isSymbolicLink() ? 'a symbolic link' : st.isDirectory() ? 'a directory' : 'not a regular file';
}

function partsBelow(root, file) {
  const rel = path.relative(root, file);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`refusing to write ${file}: not under ${root}`);
  }
  return rel.split(path.sep);
}

function writeBoxFile(root, file, text, { mode = 0o644 } = {}) {
  const parts = partsBelow(root, file);
  let cur = root;
  for (const part of parts.slice(0, -1)) {
    cur = path.join(cur, part);
    const st = lstatOrNull(cur);
    if (!st) { fs.mkdirSync(cur, { mode: 0o700 }); continue; }
    if (!st.isDirectory()) throw new Error(`refusing to write ${file}: ${cur} is ${describe(st)}`);
  }
  const tmp = `${file}.tmp`;
  for (const p of [file, tmp]) {
    const st = lstatOrNull(p);
    if (st && !st.isFile()) throw new Error(`refusing to write ${file}: ${p} is ${describe(st)}`);
  }
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, text, { mode, flag: 'wx' });
  fs.renameSync(tmp, file);
}

function openRegular(file) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let fd;
  try { fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK); } catch { return null; }
  let st;
  try { st = fs.fstatSync(fd); } catch { fs.closeSync(fd); return null; }
  if (!st.isFile()) { fs.closeSync(fd); return null; }
  return { fd, size: st.size };
}

function readBoxBytes(file, max, { tail = false } = {}) {
  const open = openRegular(file);
  if (!open) return null;
  try {
    if (!tail && open.size > max) return null;
    const start = tail ? Math.max(0, open.size - max) : 0;
    const len = open.size - start;
    const buf = Buffer.alloc(len);
    const n = fs.readSync(open.fd, buf, 0, len, start);
    return { buf: buf.subarray(0, n), truncated: start > 0 };
  } catch { return null; } finally { fs.closeSync(open.fd); }
}

function readBoxJson(file, max = BOX_JSON_MAX) {
  const r = readBoxBytes(file, max);
  if (!r) return null;
  try { return JSON.parse(r.buf.toString('utf8')); } catch { return null; }
}

function readBoxTail(file, max) {
  const r = readBoxBytes(file, max, { tail: true });
  return r ? { text: r.buf.toString('utf8'), truncated: r.truncated } : null;
}

function boxText(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : BOX_TEXT_PLACEHOLDER;
  if (typeof v === 'string' && (BOX_TOKEN_RE.test(v) || BOX_ISO_DATE_RE.test(v))) return v;
  return BOX_TEXT_PLACEHOLDER;
}

module.exports = { writeBoxFile, readBoxJson, readBoxTail, boxText, BOX_JSON_MAX, BOX_TEXT_PLACEHOLDER };
