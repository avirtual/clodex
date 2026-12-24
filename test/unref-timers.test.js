'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');

test('unrefTimersAtEnd: a file ends on its own over timers left running, which are unref\'d and not cleared', () => {
  const dir = mkTmpRoot('clx-unref-');
  const file = path.join(dir, 'leaves-timers.js');
  fs.writeFileSync(file, `'use strict';
const { test, after } = require('node:test');
require(${JSON.stringify(path.join(__dirname, 'lib', 'unref-timers'))}).unrefTimersAtEnd();
const left = {};
test('a timer a test waits on fires', () => new Promise((r) => { setTimeout(r, 5); }));
test('a promisified one too', () => require('node:util').promisify(setTimeout)(5));
test('leaves some', () => {
  left.timeout = setTimeout(() => {}, 1e8);
  left.interval = setInterval(() => {}, 1e8);
  left.during = left.timeout.hasRef();
});
after(() => { left.late = setTimeout(() => {}, 1e8); });
process.on('exit', () => {
  const show = (t) => [t.hasRef(), t._destroyed];
  require('node:fs').writeFileSync(${JSON.stringify(path.join(dir, 'seen.json'))},
    JSON.stringify([left.during, show(left.timeout), show(left.interval), show(left.late)]));
});
`);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', env });
  assert.strictEqual(r.signal, null, 'the file ended before the limit');
  assert.strictEqual(r.status, 0, r.stdout);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'seen.json'), 'utf8')),
    [true, [false, false], [false, false], [false, false]]);
});
