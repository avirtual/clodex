'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { CASES, runCase, devTarget } = require('../scripts/inspector-probe');

function target() {
  try {
    const t = devTarget();
    return fs.existsSync(t.execPath) ? t : null;
  } catch { return null; }
}

const TARGET = target();
const SKIP = !TARGET ? 'dev Electron binary missing' : process.platform !== 'darwin' ? 'the desktop app is macOS only' : false;

test('the probe covers the signal, the allow variable, the flag and NODE_OPTIONS', () => {
  assert.deepStrictEqual(CASES.map((c) => c.opts), [
    {},
    { allow: true },
    { args: ['--inspect=0'] },
    { nodeOptions: '--inspect=0' },
  ]);
});

for (const c of CASES) {
  test(`dev Electron through main.js: ${c.name}`, { skip: SKIP }, async () => {
    const { ok, result } = await runCase(c, TARGET);
    assert.ok(ok, JSON.stringify(result, null, 2));
  });
}
