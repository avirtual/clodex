'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { contextsPath } = require('./contexts');
const { pinFileText, pinOptions } = require('./ssh-pin');

const refuse = (reason) => ({ ok: false, reason });

function isOwnPrivateFolder(folder) {
  try {
    const st = fs.lstatSync(folder);
    return st.isDirectory() && st.uid === process.getuid() && (st.mode & 0o077) === 0;
  } catch { return false; }
}

function lookAt(file, text) {
  let st;
  try { st = fs.lstatSync(file); } catch (e) { return e.code === 'ENOENT' ? 'absent' : 'differs'; }
  if (!st.isFile()) return 'differs';
  try { return fs.readFileSync(file).equals(Buffer.from(text)) ? 'same' : 'differs'; } catch { return 'differs'; }
}

function writeNew(file, text) {
  const temp = path.join(path.dirname(file), `.${process.pid}-${crypto.randomBytes(8).toString('hex')}.tmp`);
  let fd;
  try { fd = fs.openSync(temp, 'wx', 0o600); } catch { return false; }
  try {
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.linkSync(temp, file);
    return true;
  } catch (e) {
    return e.code === 'EEXIST';
  } finally {
    try { fs.unlinkSync(temp); } catch {}
  }
}

function pinFile(pin, { dir = path.join(path.dirname(contextsPath()), 'pins') } = {}) {
  const text = pinFileText(pin);
  if (typeof text !== 'string') return text;
  const name = `${crypto.createHash('sha256').update(text).digest('hex').slice(0, 32)}.pin`;
  const file = path.join(dir, name);
  const options = pinOptions(file);
  if (!Array.isArray(options)) return options;

  const folder = path.dirname(file);
  try { fs.mkdirSync(folder, { mode: 0o700 }); } catch {}
  if (!isOwnPrivateFolder(folder)) return refuse('pin-folder');

  let found = lookAt(file, text);
  if (found === 'absent') {
    if (!writeNew(file, text)) return refuse('pin-file-unwritable');
    found = lookAt(file, text);
  }
  return found === 'same' ? { ok: true, path: file } : refuse('pin-file-differs');
}

module.exports = { pinFile };
