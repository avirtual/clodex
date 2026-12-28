'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { CASES, probeOnce, runCase, devTarget, withTarget } = require('../scripts/inspector-probe');

function target() {
  try {
    const t = devTarget();
    return fs.existsSync(t.execPath) ? t : null;
  } catch { return null; }
}

const TARGET = target();
const SKIP = !TARGET ? 'dev Electron binary missing' : process.platform !== 'darwin' ? 'the desktop app is macOS only' : false;

test('the probe covers the signal, the allow variable, the flags and NODE_OPTIONS', () => {
  assert.deepStrictEqual(CASES.map((c) => c.opts), [
    {},
    { allow: true },
    { args: ['--inspect=0'] },
    { nodeOptions: '--inspect=0' },
    { args: ['--remote-debugging-port=0'] },
    { args: ['--remote-debugging-pipe'] },
    { allow: true, args: ['--remote-debugging-port=0'] },
  ]);
});

for (const c of CASES) {
  test(`dev Electron through main.js: ${c.name}`, { skip: SKIP }, async () => {
    const { ok, result } = await runCase(c, TARGET);
    assert.ok(ok, JSON.stringify(result, null, 2));
  });
}

test('the signal cases fail when the app that answered is not the expected kind', () => {
  const closed = { alive: true, ports: [], stderr: '', signalled: { url: null }, code: 0 };
  const opened = { alive: true, ports: [9], stderr: 'Debugger listening on ws://127.0.0.1:9/x', code: 0 };
  for (const [index, result] of [[0, closed], [1, opened]]) {
    for (const [packaged, isPackaged, ok] of [[true, true, true], [false, false, true], [false, true, false], [true, false, false]]) {
      const r = { ...result, ready: { packaged, childSeesAllow: false } };
      assert.strictEqual(CASES[index].want(r, { isPackaged }), ok, `${CASES[index].name}: app ${packaged}, expected ${isPackaged}`);
    }
  }
});

test('a DMG that will not detach replaces neither the probe result nor its error', async (t) => {
  const root = mkTmpRoot('clodex-inspector-dmg-');
  const bin = path.join(root, 'bin');
  const tmp = path.join(root, 'tmp');
  const log = path.join(root, 'detached');
  fs.mkdirSync(bin);
  fs.mkdirSync(tmp);
  fs.writeFileSync(path.join(bin, 'hdiutil'), `#!/bin/sh
if [ "$1" = attach ]; then
  mkdir -p "$6/Clodex.app/Contents/MacOS" && : > "$6/Clodex.app/Contents/MacOS/Clodex"
else
  echo "$2" >> '${log}'
  exit 16
fi
`, { mode: 0o755 });
  const saved = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR };
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  process.env.PATH = `${bin}:${saved.PATH}`;
  process.env.TMPDIR = tmp;
  const warn = t.mock.method(console, 'error', () => {});

  const got = await withTarget('/x/Clodex.dmg', async (target) => target);
  const mnt = path.dirname(path.dirname(path.dirname(path.dirname(got.execPath))));
  assert.strictEqual(path.dirname(mnt), tmp);
  assert.deepStrictEqual(got, { execPath: path.join(mnt, 'Clodex.app', 'Contents', 'MacOS', 'Clodex'), isPackaged: true });
  await assert.rejects(withTarget('/x/Clodex.dmg', async () => { throw new Error('the real failure'); }), /^Error: the real failure$/);

  const left = fs.readdirSync(tmp).map((d) => path.join(tmp, d)).sort();
  assert.strictEqual(left.length, 2, 'ENTER: both mounts stayed, so both removals threw');
  assert.deepStrictEqual(fs.readFileSync(log, 'utf8').trim().split('\n').sort(), left);
  assert.strictEqual(warn.mock.callCount(), 2);
});

test('a process that outlives the child and holds its pipes does not hang probeOnce', { timeout: 60000 }, async (t) => {
  const pidFile = path.join(mkTmpRoot('clodex-inspector-pids-'), 'pid');
  const pid = () => (fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0);
  t.after(() => { if (pid()) { try { process.kill(pid(), 'SIGKILL'); } catch {} } });
  const boot = `const g = require('node:child_process').spawn(process.execPath, ['-e', "require('node:fs').writeSync(3, 'up'); setTimeout(() => {}, 8000)"], { stdio: ['ignore', 'inherit', 'inherit', 'pipe'] });
g.stdio[3].once('data', () => {
  require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
  process.stderr.write('left a holder', () => process.exit(3));
});`;
  const specFor = ({ env }) => ({ command: process.execPath, args: ['-e', boot], env });
  const r = await probeOnce({ execPath: process.execPath, isPackaged: false, specFor, graceMs: 50 });
  assert.deepStrictEqual({ code: r.code, signal: r.signal, timedOut: r.timedOut }, { code: 3, signal: null, timedOut: false });
  assert.ok(r.stderr.startsWith('left a holder'), r.stderr);
  assert.doesNotThrow(() => process.kill(pid(), 0));
});
