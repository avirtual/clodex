'use strict';

const assert = require('node:assert');
const { inspect } = require('node:util');

function checkedPid(value) {
  const text = typeof value === 'string' ? value.trim() : null;
  const pid = typeof value === 'number' ? value : (text !== null && /^\d+$/.test(text) ? Number(text) : NaN);
  assert.ok(Number.isInteger(pid) && pid > 1 && pid !== process.pid,
    `refusing to signal: ${inspect(value)} is not a pid greater than 1 other than this process (${process.pid})`);
  return pid;
}

function killPid(value, signal) {
  const pid = checkedPid(value);
  return process.kill(pid, signal);
}

function killGroup(value, signal) {
  const pid = checkedPid(value);
  return process.kill(-pid, signal);
}

module.exports = { killPid, killGroup, checkedPid };
