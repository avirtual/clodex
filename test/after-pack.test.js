'use strict';

const test = require('node:test');
const assert = require('node:assert');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');

test('afterPack turns the inspect fuse off, then signs ad hoc as its last step', async (t) => {
  const out = mkTmpRoot('clodex-afterpack-');
  const app = path.join(out, 'Clodex.app');
  const helper = path.join(app, 'Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper');
  fs.mkdirSync(path.dirname(helper), { recursive: true });
  fs.writeFileSync(helper, '');
  const calls = [];
  const fuses = require('@electron/fuses');
  const hook = require.resolve('../build/afterPack.js');
  const fusesId = require.resolve('@electron/fuses');
  const realExports = require.cache[fusesId].exports;
  require.cache[fusesId].exports = {
    FuseVersion: fuses.FuseVersion,
    FuseV1Options: fuses.FuseV1Options,
    flipFuses: async (...a) => { await null; calls.push(['fuse', ...a]); },
  };
  t.mock.method(childProcess, 'execSync', (cmd) => { calls.push(['exec', cmd]); });
  t.mock.method(console, 'log', () => {});
  delete require.cache[hook];
  t.after(() => { require.cache[fusesId].exports = realExports; delete require.cache[hook]; });

  await require(hook).default({
    electronPlatformName: 'darwin', appOutDir: out, arch: 3, packager: { appInfo: { productFilename: 'Clodex' } },
  });

  assert.deepStrictEqual(calls, [
    ['fuse', app, { version: '1', 3: false }],
    ['exec', `codesign --force --deep --sign - "${app}"`],
  ]);
  assert.strictEqual(fuses.FuseV1Options[3], 'EnableNodeCliInspectArguments');
});
