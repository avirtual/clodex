'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const { mkTmpRoot, restoreFsync } = require('./lib/tmp-roots.js');
const { atomicWriteFileSync } = require('../fs-util');

const CALLS = ['fsyncSync', 'fsync', 'fdatasyncSync', 'fdatasync', 'handle.sync', 'handle.datasync'];

async function outcomes(dir) {
  const file = path.join(dir, 'probe.txt');
  fs.writeFileSync(file, 'x');
  const fd = fs.openSync(file, 'r');
  fs.closeSync(fd);
  const handle = await fs.promises.open(file, 'r');
  await handle.close();
  const attempts = {
    fsyncSync: async () => fs.fsyncSync(fd),
    fsync: () => promisify(fs.fsync)(fd),
    fdatasyncSync: async () => fs.fdatasyncSync(fd),
    fdatasync: () => promisify(fs.fdatasync)(fd),
    'handle.sync': () => handle.sync(),
    'handle.datasync': () => handle.datasync(),
  };
  assert.deepStrictEqual(Object.keys(attempts), CALLS, 'ENTER: every sync call is tried');
  const out = {};
  for (const [name, run] of Object.entries(attempts)) {
    try { await run(); out[name] = 'skipped'; } catch (e) { out[name] = e.code; }
  }
  return out;
}

const all = (value) => Object.fromEntries(CALLS.map((name) => [name, value]));

test('a test process skips every fsync, and restoreFsync brings the real calls back until its result is called', async (t) => {
  const dir = mkTmpRoot('tmp-roots-fsync-');
  assert.deepStrictEqual(await outcomes(dir), all('skipped'), 'a closed descriptor syncs without an error, so nothing reached the disk call');

  const skipAgain = restoreFsync();
  t.after(skipAgain);
  assert.deepStrictEqual(await outcomes(dir), all('EBADF'), 'the real calls refuse the closed descriptor');

  skipAgain();
  assert.deepStrictEqual(await outcomes(dir), all('skipped'), 'and the skip is back for the rest of the file');
});

test('a wrapper over the skipped fsyncSync still counts the calls a durable write makes', (t) => {
  const file = path.join(mkTmpRoot('tmp-roots-fsync-'), 'kept.json');
  const under = fs.fsyncSync;
  let calls = 0;
  fs.fsyncSync = (...args) => { calls += 1; return under(...args); };
  t.after(() => { fs.fsyncSync = under; });
  atomicWriteFileSync(file, 'body');
  assert.strictEqual(calls, 2, 'the file and its directory');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'body');
});
