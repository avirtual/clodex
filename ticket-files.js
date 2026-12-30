'use strict';

const crypto = require('crypto');

const SEAT_FILE_MAX_BYTES = 5 * 1024 * 1024;
const READ_CHUNK_BYTES = 256 * 1024;
const MAX_DEPTH = 8;

const printable = (name) => String(name).replace(/[\x00-\x1f\x7f]/g, '?');

function seatWorkRoot({ seatFolderSplit, getWorkRoot }) {
  if (typeof seatFolderSplit !== 'function' || seatFolderSplit() !== true) return null;
  const work = typeof getWorkRoot === 'function' ? getWorkRoot() : null;
  return work && work.split === true && work.root ? work.root : null;
}

function renameOver(fs, tmp, file, write) {
  try {
    write();
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

function writeAside({ fs, path }, file, write) {
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW = 0 } = fs.constants;
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  renameOver(fs, tmp, file, () => {
    try { write(fd); } finally { fs.closeSync(fd); }
  });
}

function openAppend({ fs }, file, { read = false, mode = 0o600 } = {}) {
  const { O_RDWR, O_WRONLY, O_CREAT, O_APPEND, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
  let fd;
  try { fd = fs.openSync(file, (read ? O_RDWR : O_WRONLY) | O_CREAT | O_APPEND | O_NOFOLLOW | O_NONBLOCK, mode); } catch (e) {
    if (e.code === 'ELOOP') return { refused: 'link' };
    if (e.code === 'ENXIO') return { refused: 'not-regular' };
    throw e;
  }
  let refused = 'unread';
  try {
    const st = fs.fstatSync(fd);
    refused = !st.isFile() ? 'not-regular' : st.nlink !== 1 ? 'hard-link' : null;
  } finally { if (refused) fs.closeSync(fd); }
  return refused ? { refused } : { fd };
}

function refusedWrite(warn, reason, rawName) {
  const name = printable(rawName);
  warn(`ticket file refused (${reason}): ${name}`);
  return Object.assign(new Error(`refused (${reason}): ${name}`), { refused: reason });
}

function createTicketFiles({ fs, path, ensureDir, log }) {
  const refusal = (reason, rawName) => refusedWrite((msg) => log.warn('ticket', msg), reason, rawName);

  function chainReason({ base, dir }) {
    let realBase;
    try { realBase = fs.realpathSync(base); } catch (e) { return e.code === 'ENOENT' ? null : 'folder-unread'; }
    let probe = dir;
    for (;;) {
      try { fs.lstatSync(probe); break; } catch (e) {
        if (probe === base || !['ENOENT', 'ENOTDIR'].includes(e.code)) return 'folder-unread';
        probe = path.dirname(probe);
      }
    }
    let real;
    try { real = fs.realpathSync(probe); } catch (e) { return ['ENOENT', 'ELOOP'].includes(e.code) ? 'folder-link' : 'folder-unread'; }
    return real === path.join(realBase, path.relative(base, probe)) ? null : 'folder-link';
  }

  function checkChain(dest, name) {
    const reason = chainReason(dest);
    if (reason) throw refusal(reason, name);
  }

  function openFolder(dest, name) {
    ensureDir(dest.base);
    checkChain(dest, name);
    ensureDir(dest.dir);
    checkChain(dest, name);
  }

  const guarded = () => !!fs.constants && fs.constants.O_NOFOLLOW !== undefined;

  function put(dest, name, data, { aside = false } = {}) {
    const file = path.join(dest.dir, name);
    if (!guarded()) {
      ensureDir(dest.dir);
      if (aside) renameOver(fs, `${file}.tmp`, file, () => fs.writeFileSync(`${file}.tmp`, data));
      else fs.writeFileSync(file, data);
      return file;
    }
    openFolder(dest, name);
    writeAside({ fs, path }, file, (fd) => fs.writeFileSync(fd, data));
    return file;
  }

  function append(dest, name, data) {
    const file = path.join(dest.dir, name);
    if (!guarded()) {
      ensureDir(dest.dir);
      fs.appendFileSync(file, data);
      return file;
    }
    openFolder(dest, name);
    const { fd, refused } = openAppend({ fs }, file);
    if (refused) throw refusal(refused, name);
    try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
    return file;
  }

  function drop(dest, name) {
    if (guarded()) checkChain(dest, name);
    fs.unlinkSync(path.join(dest.dir, name));
  }

  function readChunks(file, take) {
    const { O_RDONLY = 0, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants || {};
    let fd;
    try { fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK); } catch (e) {
      if (e.code === 'ELOOP') return { refused: 'link' };
      throw e;
    }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return { refused: 'not-regular' };
      if (st.nlink !== 1) return { refused: 'hard-link' };
      if (st.size > SEAT_FILE_MAX_BYTES) return { refused: 'too-big' };
      const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
      let bytes = 0;
      for (;;) {
        const n = fs.readSync(fd, buf, 0, buf.length, null);
        if (!n) break;
        bytes += n;
        if (bytes > SEAT_FILE_MAX_BYTES) return { refused: 'too-big' };
        take(buf.subarray(0, n));
      }
      return { bytes };
    } finally { fs.closeSync(fd); }
  }

  function readRegular(file) {
    const hash = crypto.createHash('sha256');
    const got = readChunks(file, (chunk) => hash.update(chunk));
    return got.refused ? got : { ...got, sha256: hash.digest('hex') };
  }

  function readText(dest, rawName) {
    const name = path.basename(rawName);
    try {
      checkChain(dest, name);
      const parts = [];
      const got = readChunks(path.join(dest.dir, name), (chunk) => parts.push(Buffer.from(chunk)));
      if (got.refused) throw refusal(got.refused, name);
      return Buffer.concat(parts).toString('utf8');
    } catch (e) {
      if (!e.refused && e.code !== 'ENOENT') refusal('unread', name);
      return null;
    }
  }

  function hashFile(dest, name) {
    checkChain(dest, name);
    try {
      const got = readRegular(path.join(dest.dir, name));
      if (got.refused) throw refusal(got.refused, name);
      return { path: name, ...got };
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }

  function* walk(dest, skip, abs = dest.dir, rel = '', depth = 0) {
    let names;
    try { names = fs.readdirSync(abs); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    for (const name of names) {
      const full = path.join(abs, name);
      const relPath = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(full);
      if (st.isDirectory()) {
        if (depth >= MAX_DEPTH) throw Object.assign(new Error(`${relPath} is nested deeper than ${MAX_DEPTH} levels under ${dest.dir}`), { hand: true, reason: 'too-deep' });
        const reason = chainReason({ base: dest.base, dir: full });
        if (reason) yield { relPath, reason };
        else yield* walk(dest, skip, full, relPath, depth + 1);
        continue;
      }
      if (!rel && skip && skip.test(name)) continue;
      yield { relPath, full, reason: st.isFile() ? null : st.isSymbolicLink() ? 'link' : 'not-regular' };
    }
  }

  function checkQuiet(dest) {
    const reason = chainReason(dest);
    if (reason) throw refusedWrite(() => {}, reason, path.basename(dest.dir));
  }

  function holdsAny(dest, { skip = null } = {}) {
    checkQuiet(dest);
    return !walk(dest, skip).next().done;
  }

  function list(dest, { skip = null, max, quiet = false }) {
    const files = [];
    const refused = [];
    const add = (to, row) => {
      if (to.length >= max) throw Object.assign(new Error(`more than ${max} files under ${dest.dir}`), { hand: true, reason: 'too-many' });
      to.push(row);
    };
    if (quiet) checkQuiet(dest);
    else checkChain(dest, path.basename(dest.dir));
    for (const { relPath, full, reason } of walk(dest, skip)) {
      const got = reason ? { refused: reason } : readRegular(full);
      if (got.refused) add(refused, { path: relPath, reason: got.refused });
      else add(files, { path: relPath, ...got });
    }
    const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    if (refused.length) log.warn('ticket', `ticket files refused: ${refused.map((r) => `${printable(path.basename(r.path))} (${r.reason})`).slice(0, 20).join(', ')}`);
    return { files: files.sort(byPath), refused: refused.sort(byPath) };
  }

  function openable(dest) {
    let st;
    try { st = fs.lstatSync(dest.dir); } catch { return false; }
    const reason = chainReason(dest);
    if (reason) refusal(reason, path.basename(dest.dir));
    return !reason && st.isDirectory();
  }

  function canonicalDir(dir) {
    const whole = path.resolve(dir);
    for (let probe = whole; ; probe = path.dirname(probe)) {
      try { return path.join(fs.realpathSync(probe), path.relative(probe, whole)); } catch {
        if (probe === path.dirname(probe)) return whole;
      }
    }
  }

  const sameFolder = (a, b) => canonicalDir(a) === canonicalDir(b);

  return { put, append, drop, hashFile, readText, list, holdsAny, openable, sameFolder };
}

module.exports = { createTicketFiles, seatWorkRoot, writeAside, openAppend, refusedWrite, SEAT_FILE_MAX_BYTES };
