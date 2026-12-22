'use strict';

const { createMergeHold } = require('../../merge-hold');

let built = 0;

function testMergeHold(over = {}) {
  built += 1;
  return createMergeHold({
    fs: require('node:fs'), git: require('../../git-worktree'), now: () => Date.now(), pid: process.pid,
    host: 'test-host', hostId: 'test-host-id', instance: `fixture-${built}`,
    isAlive: (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } },
    log: { warn: () => {} }, ...over,
  });
}

module.exports = { testMergeHold };
