'use strict';
const fs = require('fs');

const [dataLock, homeLock, waitArg] = process.argv.slice(2);
const waitMs = Math.max(0, parseInt(waitArg, 10) || 0);
const deadline = Date.now() + waitMs;

function say(answer) {
  fs.writeSync(1, `${JSON.stringify(answer)}\n`);
}

const SQLITE_NAMES = { 5: 'BUSY', 8: 'READONLY', 10: 'IOERR', 13: 'FULL', 14: 'CANTOPEN', 26: 'NOTADB' };
function codeOf(e) {
  if (e && typeof e.errcode === 'number') return `SQLITE_${SQLITE_NAMES[e.errcode & 0xff] || e.errcode}`;
  return (e && e.code) || 'ERROR';
}

function busy(e) {
  return !!(e && typeof e.errcode === 'number' && (e.errcode & 0xff) === 5);
}

let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch {
  say({ state: 'unsupported' });
  process.exit(0);
}

const held = [];
function take(which, file) {
  try {
    try { fs.closeSync(fs.openSync(file, 'wx', 0o600)); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (fs.statSync(file).size !== 0) return { state: 'unknown', which, code: 'LOCKFILE_NOT_EMPTY', message: `${file} is not empty; a lock file is always empty` };
    const db = new DatabaseSync(file, { timeout: Math.max(0, deadline - Date.now()) });
    held.push(db);
    db.exec('PRAGMA journal_mode=MEMORY');
    db.exec('BEGIN EXCLUSIVE');
    db.exec('CREATE TABLE IF NOT EXISTS holder (pid INTEGER NOT NULL)');
    db.prepare('INSERT INTO holder (pid) VALUES (?)').run(process.pid);
    return null;
  } catch (e) {
    if (busy(e)) return { state: 'busy', which };
    return { state: 'unknown', which, code: codeOf(e), message: String((e && e.message) || e).split('\n')[0] };
  }
}

const failed = take('data', dataLock) || (homeLock === dataLock ? null : take('home', homeLock));
if (failed) {
  say(failed);
  process.exit(0);
}
say({ state: 'held', pid: process.pid });
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
process.stdin.on('close', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
