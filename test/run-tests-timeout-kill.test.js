'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { skipWithoutPs } = require('./lib/seat-sandbox');

const ROOT = path.join(__dirname, '..');

const WEDGE = `const { test } = require('node:test');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
process.on('SIGTERM', () => {});
const grandchild = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: 'ignore' });
fs.writeFileSync('pids.json', JSON.stringify([process.pid, grandchild.pid]));
test('never ends', () => new Promise(() => setInterval(() => {}, 1000)));
`;

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('timeout: a test child that ignores SIGTERM, and its own child, are gone after the grace and the run is red', async (t) => {
  if (skipWithoutPs(t)) return;
  const root = fs.realpathSync(mkTmpRoot('clx-wedge-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  fs.writeFileSync(path.join(root, 'wedge.test.js'), WEDGE);
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^CLODEX_(TEST|SUITE)_/.test(k)) delete env[k];
  delete env.NODE_TEST_CONTEXT;
  Object.assign(env, { CLODEX_TEST_RUN_TIMEOUT_MS: '1500', CLODEX_TEST_KILL_GRACE_MS: '500' });
  let pids = [];
  try {
    const res = spawnSync(process.execPath, [path.join(root, 'scripts', 'run-tests.js'), 'wedge.test.js'],
      { encoding: 'utf8', cwd: root, timeout: 20000, killSignal: 'SIGKILL', env });
    const out = `${res.stdout}${res.stderr}`;
    pids = JSON.parse(fs.readFileSync(path.join(root, 'pids.json'), 'utf8'));
    assert.strictEqual(res.signal, null, `the runner outlived limit plus grace:\n${out.slice(-600)}`);
    assert.strictEqual(res.status, 1, out.slice(-600));
    assert.match(out, /TIMEOUT after 0\.03m in wedge\.test\.js$/m, out.slice(-600));
    assert.ok(!/TOTALS:/.test(out), out.slice(-600));
    for (let i = 0; i < 40 && pids.some(alive); i++) await new Promise((r) => setTimeout(r, 25));
    assert.deepStrictEqual(pids.filter(alive), [], 'a process of the wedged run survived it');
  } finally {
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
