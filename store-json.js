'use strict';

const nodePath = require('path');

function createStoreJson({ fs = require('fs'), log = console } = {}) {
  const unreadableLogged = new Set();
  const quarantinedFiles = new Set();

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
    quarantinedFiles.add(file);
    log.warn(`${nodePath.basename(file)} ${why}; moved aside to ${dest}`);
    return 'quarantined';
  }

  function refuseUnreadable(file) {
    throw new Error(`${nodePath.basename(file)} could not be read; refusing to save over it`);
  }

  return { readStoreJson, quarantine, refuseUnreadable, quarantinedFiles };
}

module.exports = { createStoreJson };
