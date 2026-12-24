'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');

const ROOT = path.join(__dirname, '..');
const NORMAL = "require('node:test').test('normal', () => {});\n";
const EXITS = "const { test, after } = require('node:test');\nafter(() => setImmediate(() => process.exit(0)));\ntest('one', () => {});\n";

function digest(files) {
  const root = fs.realpathSync(mkTmpRoot('clx-dcut-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['test-digest.sh', 'run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  for (const [rel, body] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), body);
  const env = { ...process.env, CLODEX_HOME: path.join(root, 'home'), HOME: root };
  delete env.NODE_TEST_CONTEXT;
  delete env.CLODEX_SEAT;
  const r = spawnSync('/bin/sh', [path.join(root, 'scripts', 'test-digest.sh')],
    { encoding: 'utf8', cwd: root, timeout: 60000, killSignal: 'SIGKILL', env });
  return { code: r.status, line: r.stderr.trim().split('\n').pop() };
}

test('digest: a file cut short fails the digest and is named', () => {
  const r = digest({ 'exits.test.js': EXITS, 'normal.test.js': NORMAL });
  assert.strictEqual(r.code, 1, r.line);
  assert.match(r.line, /1 failing.*CUT SHORT: exits\.test\.js; /, r.line);
});

test('digest: files that end on their own stay green', () => {
  const r = digest({ 'normal.test.js': NORMAL });
  assert.strictEqual(r.code, 0, r.line);
  assert.match(r.line, /\] 1\/1 green \(/, r.line);
});
