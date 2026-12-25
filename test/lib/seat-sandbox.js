'use strict';

const { spawnSync } = require('node:child_process');
const { SEAT_SANDBOX_ENV, SANDBOX_SKIP_REASON } = require('../../exec-seat-wrap');

const PROBE_TIMEOUT_MS = 5000;
let probed = null;

function probePs(run = spawnSync) {
  const res = run('/bin/ps', ['-o', 'pid=', '-p', String(process.pid)], {
    encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.error) return res.error.code === 'EPERM';
  return res.status !== 0 && /Operation not permitted/.test(String(res.stderr || ''));
}

function psBlocked({ env = process.env, run = spawnSync } = {}) {
  if (env[SEAT_SANDBOX_ENV] !== '1') return false;
  if (env === process.env && run === spawnSync) {
    if (probed === null) probed = probePs();
    return probed;
  }
  return probePs(run);
}

function skipWithoutPs(t) {
  if (!psBlocked()) return false;
  t.skip(SANDBOX_SKIP_REASON);
  return true;
}

module.exports = { psBlocked, skipWithoutPs, probePs, SANDBOX_SKIP_REASON, SEAT_SANDBOX_ENV, PROBE_TIMEOUT_MS };
