'use strict';

const path = require('path');
const crypto = require('crypto');
const { resolveFs } = require('./resolve-fs');

const fs = resolveFs();

const SHOT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(png|jpe?g)$/;
const SHOT_CHUNK_MAX = 512 * 1024;
const SHOT_DROPPED_MAX = 64;
const SHOT_NAME_MAX = 100;
const SHOT_LIMITS = Object.freeze({ fileMax: 16 * 1024 ** 2, countMax: 64, jobMax: 40 * 1024 ** 2 });
const READ_CHUNK = 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

const magicOf = (name) => (name.endsWith('.png') ? PNG_MAGIC : JPEG_MAGIC);

function copyOne(file, dest, magic, lim, room) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch { return { reason: 'not-regular' }; }
  let out = null;
  let kept = false;
  try {
    if (!fs.fstatSync(fd).isFile()) return { reason: 'not-regular' };
    const hash = crypto.createHash('sha256');
    const buf = Buffer.alloc(READ_CHUNK);
    let bytes = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, lim.fileMax + 1 - bytes), null);
      if (n === 0) break;
      const part = buf.subarray(0, n);
      if (bytes === 0 && (n < magic.length || !part.subarray(0, magic.length).equals(magic))) return { reason: 'type' };
      bytes += n;
      if (bytes > lim.fileMax) return { reason: 'too-big' };
      if (bytes > room) continue;
      if (out == null) out = fs.openSync(dest, 'wx', 0o600);
      fs.writeSync(out, part);
      hash.update(part);
    }
    if (bytes === 0) return { reason: 'type' };
    if (bytes > room) return { reason: 'over-bytes' };
    kept = true;
    return { bytes, sha256: hash.digest('hex') };
  } finally {
    fs.closeSync(fd);
    if (out != null) fs.closeSync(out);
    if (!kept) fs.rmSync(dest, { force: true });
  }
}

function collectShots({ src, dest, limits = {} }) {
  const lim = { ...SHOT_LIMITS, ...limits };
  const files = [];
  const dropped = [];
  const drop = (name, reason) => {
    if (dropped.length < SHOT_DROPPED_MAX) dropped.push({ name: name.slice(0, SHOT_NAME_MAX), reason });
  };
  let names = [];
  try {
    if (fs.lstatSync(src).isDirectory()) names = fs.readdirSync(src).sort();
  } catch {}
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  let total = 0;
  for (const name of names) {
    if (!SHOT_NAME_RE.test(name)) { drop(name, 'name'); continue; }
    if (files.length >= lim.countMax) { drop(name, 'over-count'); continue; }
    const got = copyOne(path.join(src, name), path.join(dest, String(files.length)), magicOf(name), lim, lim.jobMax - total);
    if (got.reason) { drop(name, got.reason); continue; }
    files.push({ name, bytes: got.bytes, sha256: got.sha256 });
    total += got.bytes;
  }
  return { state: 'ready', files, dropped };
}

function readShot(file, total, offset, length) {
  const len = Math.max(0, Math.min(SHOT_CHUNK_MAX, length, total - offset));
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(file, 'r');
  let got = 0;
  try {
    while (got < len) {
      const n = fs.readSync(fd, buf, got, len - got, offset + got);
      if (n === 0) break;
      got += n;
    }
  } finally { fs.closeSync(fd); }
  return buf.subarray(0, got);
}

module.exports = { collectShots, readShot, SHOT_NAME_RE, SHOT_CHUNK_MAX, SHOT_LIMITS };
