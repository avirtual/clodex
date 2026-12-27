'use strict';

const nodePath = require('path');
const { atomicWriteFileSync } = require('./fs-util');

function createStoreJson({ fs = require('fs'), log = console } = {}) {
  const unreadableLogged = new Set();
  const quarantinedFiles = new Map();

  function readStoreJson(file, isShape = null) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf-8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return { state: 'absent' };
      if (!unreadableLogged.has(file)) {
        unreadableLogged.add(file);
        log.error(`${nodePath.basename(file)} could not be read (${(e && e.code) || e}); saves to it are refused`);
      }
      return { state: 'unreadable' };
    }
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      return { state: quarantine(file, 'could not be parsed') };
    }
    if (isShape && !isShape(value)) return { state: quarantine(file, 'has the wrong shape') };
    unreadableLogged.delete(file);
    return { state: 'ok', value };
  }

  function quarantine(file, why) {
    const dest = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      fs.renameSync(file, dest);
    } catch (e) {
      if (!unreadableLogged.has(file)) {
        unreadableLogged.add(file);
        log.error(`${nodePath.basename(file)} ${why}; could not be moved aside (${(e && e.code) || e}); saves to it are refused`);
      }
      return 'unreadable';
    }
    unreadableLogged.delete(file);
    quarantinedFiles.set(file, dest);
    log.warn(`${nodePath.basename(file)} ${why}; moved aside to ${dest}`);
    return 'quarantined';
  }

  function refuseUnreadable(file) {
    throw new Error(`${nodePath.basename(file)} could not be read; refusing to save over it`);
  }

  return { readStoreJson, quarantine, refuseUnreadable, quarantinedFiles };
}

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function createStateFile({ dir, name, isShape = isPlainObject, fs = require('fs'), log = null, tag }) {
  const file = nodePath.join(dir, name);
  const say = (line) => (log ? log.warn(tag, line) : console.warn(line));
  const { readStoreJson } = createStoreJson({ fs, log: { warn: say, error: say } });
  let unread = false;

  function read() {
    const r = readStoreJson(file, isShape);
    unread = r.state === 'unreadable';
    return r.state === 'ok' ? r.value : null;
  }

  function save(value) {
    if (unread) return false;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    atomicWriteFileSync(file, `${JSON.stringify(value)}\n`);
    return true;
  }

  return { file, read, save, unread: () => unread, regain: () => (unread ? read() : null) };
}

module.exports = { createStoreJson, createStateFile, isPlainObject };
