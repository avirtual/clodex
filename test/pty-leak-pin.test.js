'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FIXED_VERSION = '1.2.0-beta.19';
const probe = require('../scripts/pty-leak-probe');

const LSOF = [
  'COMMAND   PID   USER   FD     TYPE             DEVICE  SIZE/OFF   NODE NAME',
  'Electron 4242 bogdan  cwd      DIR               1,18       640   2 /',
  'Electron 4242 bogdan    5u  KQUEUE                                  count=0, state=0xa',
  'Electron 4242 bogdan   21u     CHR               15,0     0t101  645 /dev/ptmx',
  'Electron 4242 bogdan   22u     CHR              16,12       0t0  701 /dev/ttys012',
  'Electron 4242 bogdan   23u  KQUEUE                                  count=0, state=0x8',
  'Electron 4242 bogdan   24u     CHR               15,0     0t101  645 /dev/ptmx',
  'Electron 4242 bogdan   25u    unix 0x2bd9e8f6c1a4f3a1       0t0      /Users/bogdan/.clodex/run/x/ptmx',
  '',
].join('\n');

test('pty leak: package.json pins the node-pty release that closes the spare pty and the kqueue per spawn, and the lock agrees', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf-8'));
  assert.strictEqual(pkg.dependencies['node-pty'], FIXED_VERSION,
    'node-pty must be pinned exactly: 1.1.0, the latest stable, keeps one /dev/ptmx and one kqueue handle open per terminal started, and a range would resolve back to it');
  assert.strictEqual(lock.packages[''].dependencies['node-pty'], FIXED_VERSION, 'the lock root disagrees with package.json');
  const entry = lock.packages['node_modules/node-pty'];
  assert.strictEqual(entry.version, FIXED_VERSION, 'the lock resolves node-pty to a different version than package.json pins');
  assert.ok(entry.resolved.endsWith(`/node-pty-${FIXED_VERSION}.tgz`), `the lock's tarball is not ${FIXED_VERSION}: ${entry.resolved}`);
});

test('pty leak: the probe reads /dev/ptmx and kqueue handles out of lsof and ignores paths that merely contain the words', () => {
  assert.deepStrictEqual(probe.parseHandles(LSOF), { ptmx: 2, ttys: 1, kqueue: 2 });
  assert.deepStrictEqual(probe.parseHandles(''), { ptmx: 0, ttys: 0, kqueue: 0 });
});

test('pty leak: the probe counts a terminal master under the macOS and the Linux name, and no other line', () => {
  const rows = [
    ['node 4242 bogdan   21u  CHR  15,0  0t101  645 /dev/ptmx', 1],
    ['node 4242 bogdan   21u  CHR   5,2    0t0    2 /dev/pts/ptmx', 1],
    ['node 4242 bogdan   22u  CHR 136,3    0t0    6 /dev/pts/3', 0],
    ['node 4242 bogdan   23r  REG   8,1     10   77 /tmp/x/dev/ptmx.txt', 0],
    ['node 4242 bogdan   24r  REG   8,1     10   78 /work/dev/ptmx', 0],
  ];
  for (const [line, masters] of rows) assert.strictEqual(probe.parseHandles(`${line}\n`).ptmx, masters, line);
});

test('pty leak: the verdict is BLIND when the control terminal is not in the count, whatever else was read', () => {
  const at = (ptmx) => ({ ptmx, ttys: 0, kqueue: 6 });
  const rows = [
    ['seen, no growth', { idle: at(0), held: at(1), before: at(0), after: at(0) }, 'ok'],
    ['seen, growth', { idle: at(0), held: at(1), before: at(0), after: at(40) }, 'LEAK'],
    ['not seen, no growth', { idle: at(0), held: at(0), before: at(0), after: at(0) }, 'BLIND'],
    ['not seen, growth', { idle: at(1), held: at(1), before: at(1), after: at(41) }, 'BLIND'],
  ];
  for (const [name, readings, expected] of rows) assert.strictEqual(probe.verdict(readings), expected, name);
});

test('pty leak: the probe fails when either the pty or the kqueue count grew, and only then', () => {
  const base = { ptmx: 1, ttys: 0, kqueue: 6 };
  assert.strictEqual(probe.grew(base, { ptmx: 1, ttys: 0, kqueue: 6 }), false);
  assert.strictEqual(probe.grew(base, { ptmx: 0, ttys: 0, kqueue: 5 }), false);
  assert.strictEqual(probe.grew(base, { ptmx: 1, ttys: 40, kqueue: 6 }), false, 'ttys is reported but not judged: revoked slaves come and go');
  assert.strictEqual(probe.grew(base, { ptmx: 41, ttys: 0, kqueue: 6 }), true, 'ENTER: the 1.1.0 shape, one spare /dev/ptmx per terminal');
  assert.strictEqual(probe.grew(base, { ptmx: 1, ttys: 0, kqueue: 46 }), true, 'ENTER: the 1.1.0 shape, one kqueue per terminal');
  assert.strictEqual(probe.TERMINALS, 40);
});

test('pty leak: the probe runs its count under the Electron it is given, as node, with a bounded wait', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'pty-leak-probe.js'), 'utf-8');
  assert.ok(src.includes("ELECTRON_RUN_AS_NODE: '1'"), 'the count child must run as node, or the Electron binary opens a window and never exits');
  assert.ok(/spawnSync\(exe, \[__filename, '--count', moduleDir\], \{[\s\S]*?timeout: CHILD_TIMEOUT_MS/.test(src), 'the count child has no timeout');
  assert.ok(src.includes("'Contents', 'Resources', 'app.asar', 'node_modules', 'node-pty'"), 'the --dmg mode must load node-pty from the packaged app.asar, the way scripts/dmg-pty-probe.sh does');
});

test('pty leak: a wrong argument or a missing DMG exits 2, never a pass, without touching node-pty', async () => {
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    assert.strictEqual(await probe.main(['--bogus']), 2);
    assert.strictEqual(await probe.main(['--dmg', path.join(ROOT, 'no-such-file.dmg')]), 2);
    assert.strictEqual(probe.probeDmg(undefined), 2);
  } finally {
    console.error = orig;
  }
  assert.match(errors[0], /^usage: /);
  assert.match(errors[1], /no such file: .*no-such-file\.dmg$/);
});

test('pty leak: release.sh runs the probe on the dev tree in the preflight and on the built DMG beside the DMG pty probe', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'release.sh'), 'utf-8');
  const smoke = src.indexOf('run node scripts/electron-smoke.js || die ');
  const dev = src.indexOf('run node scripts/pty-leak-probe.js || die ');
  const bump = src.indexOf('CUR_VERSION="$(node -p');
  const pty = src.indexOf('run bash scripts/dmg-pty-probe.sh "$DMG" || die ');
  const leak = src.indexOf('run node scripts/pty-leak-probe.js --dmg "$DMG" || die ');
  assert.ok(smoke > 0 && pty > 0 && bump > 0, 'ENTER: the Electron smoke, the DMG pty probe and the bump are still in release.sh');
  assert.ok(dev > smoke && dev < bump, 'release.sh must run scripts/pty-leak-probe.js on the dev tree in the preflight, before the version bump: a stale node_modules fails in seconds there instead of after the DMG build');
  assert.ok(leak > pty, 'release.sh does not run scripts/pty-leak-probe.js on the DMG after the pty probe');
});
