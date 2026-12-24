'use strict';

const { spawnSync } = require('node:child_process');

function bashVersion(bin) {
  const r = spawnSync(bin, ['-c', 'echo "$BASH_VERSION"'], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  const m = /^(\d+)\.(\d+)/.exec(String(r.stdout || '').trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

const olderThan44 = (v) => !!v && v[0] * 100 + v[1] < 404;

module.exports = { bashVersion, olderThan44 };
