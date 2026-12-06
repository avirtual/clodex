'use strict';

const assert = require('assert');
const cp = require('child_process');

const HOOK_SPAWN = { timeout: 30000, killSignal: 'SIGKILL' };

function runUnread(scriptPath, input) {
  const r = cp.spawnSync('bash', [scriptPath], { ...HOOK_SPAWN, input, encoding: 'utf-8' });
  if (r.error && !(r.error.code === 'EPIPE' && r.status === 0)) throw r.error;
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout;
}

module.exports = { runUnread, HOOK_SPAWN };
