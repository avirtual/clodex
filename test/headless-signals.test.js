'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { until } = require('./lib/poll');
const { hostRoots, launchHeadless } = require('./helpers/host-launch');

const ROWS = [
  { signal: 'SIGHUP', closeConsole: false, line: / {2}SIGHUP — engine\.shutdown\(\), killing all sessions$/ },
  { signal: 'SIGHUP', closeConsole: true, line: / {2}SIGHUP — engine\.shutdown\(\), killing all sessions$/ },
  { signal: 'SIGTERM', closeConsole: false, line: / {2}SIGTERM — engine\.shutdown\(\), killing all sessions$/ },
];

for (const { signal, closeConsole, line } of ROWS) {
  test(`a real headless node sent ${signal}${closeConsole ? ' after its stdout and stderr readers are gone' : ''} shuts down and exits 0`, async (t) => {
    const { root, folders } = hostRoots('signal-host-');
    const F = folders();
    const host = launchHeadless(t, root, F);
    await host.waitFor(/ownership held/);
    await host.waitFor(/restored workspace default: /);
    const pidFile = path.join(F.data, 'headless.pid');
    assert.ok(fs.existsSync(pidFile), 'ENTER: the pid lock is held before the signal');
    if (closeConsole) {
      host.proc.stdout.destroy();
      host.proc.stderr.destroy();
    }
    host.proc.kill(signal);
    await until(() => host.out.closed, 60000);
    assert.deepStrictEqual({ code: host.out.code, signal: host.out.signal }, { code: 0, signal: null }, host.dump());
    const lines = fs.readFileSync(path.join(F.home, 'clodex.log'), 'utf8').split('\n');
    assert.strictEqual(lines.filter((l) => line.test(l)).length, 1, lines.join('\n'));
    assert.strictEqual(fs.existsSync(pidFile), false, 'the pid lock is released');
  });
}
