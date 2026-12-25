'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { until } = require('./lib/poll');
const { killPid } = require('./lib/kill-pid');
const { REPO, ELECTRON_SKIP, hostRoots, launchHeadless, launchElectronChild } = require('./helpers/host-launch');
const { takeHostFolders, LOCK_FILES, UNKNOWN_ADVICE } = require('../host-folder-lock');

const CHILD = path.join(__dirname, 'helpers', 'desktop-lock-child.js');
const { version: VERSION } = require('../package.json');
const REAL = { skip: ELECTRON_SKIP, timeout: 400000 };
const WAIT_MS = 400;
const HOLD_WAIT_MS = 5000;
const SETTLED_RE = /restored workspace default: /;
const HELD_RE = /\[startup\]\s+ownership held: /;
const STARTED_RE = /^CHILD \{"started":true\}$/m;

function desktop(t, folders, opts = {}) {
  const run = launchElectronChild(t, { ...folders, script: CHILD, appPath: opts.appPath, extra: { ...(opts.waitMs ? { CLODEX_TEST_WAIT_MS: String(opts.waitMs) } : {}), ...opts.extra } });
  const said = () => run.out.stdout.split('\n').slice(0, -1).filter((l) => l.startsWith('CHILD ')).map((l) => JSON.parse(l.slice(6)));
  const dialogs = () => said().filter((m) => m.dialog);
  return {
    ...run, said, dialogs,
    answer: (n) => run.proc.stdin.write(`${n}\n`),
    async dialog(n) {
      await until(() => dialogs().length >= n || run.out.closed, 90000);
      assert.ok(dialogs().length >= n, `dialog ${n} was shown ${run.dump()}`);
      return dialogs()[n - 1];
    },
  };
}

async function refusedDialog(b, folder, kind) {
  let n = 1;
  let shown = await b.dialog(n);
  while (n < 10 && /HOLDER_TIMEOUT/.test(shown.dialog.detail)) {
    b.answer(0);
    shown = await b.dialog(++n);
  }
  assert.strictEqual(shown.windows, 0, 'no window is open');
  assert.deepStrictEqual(shown.dialog.buttons, ['Try Again', 'Quit']);
  assert.ok(shown.dialog.detail.startsWith(`refusing to start: ${folder} is in use by another Clodex (last recorded owner: ${kind} ${VERSION}, pid `), shown.dialog.detail);
  assert.ok(!STARTED_RE.test(b.out.stdout), 'a refused desktop has not started');
  return n;
}

async function tryAgainUntilStarted(b, answered) {
  let shown = answered;
  b.answer(0);
  for (let i = 1; i < 10; i++) {
    await until(() => STARTED_RE.test(b.out.stdout) || b.dialogs().length > shown || b.out.closed, 90000);
    if (b.dialogs().length === shown) break;
    shown = b.dialogs().length;
    b.answer(0);
  }
  await b.waitFor(STARTED_RE);
}

async function refusedHeadless(t, root, folders, folder) {
  let b;
  for (let i = 0; i < 10; i++) {
    b = launchHeadless(t, root, folders);
    await b.exited;
    if (!/HOLDER_TIMEOUT/.test(b.out.stderr)) break;
  }
  assert.strictEqual(b.out.code, 1, b.dump());
  assert.ok(b.out.stderr.includes(`refusing to start: ${folder} is in use by another Clodex (last recorded owner: desktop ${VERSION}, pid `), b.dump());
  assert.ok(!HELD_RE.test(b.out.stdout), b.dump());
}

const names = (dir) => fs.readdirSync(dir).sort();
async function settledNames(dir) {
  let last = '';
  await until(() => { const now = names(dir).join(); const same = now === last; last = now; return same; }, 5000);
  return names(dir);
}

const CHROMIUM = [
  'Local State', 'Preferences', 'Cookies', 'Cookies-journal', 'Network Persistent State', 'TransportSecurity', 'Trust Tokens', 'Trust Tokens-journal',
  'DIPS', 'DIPS-wal', 'DIPS-shm', 'DIPS-journal', 'SharedStorage', 'SharedStorage-wal', 'Shared Dictionary', 'Session Storage', 'Local Storage', 'WebStorage',
  'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'GrShaderCache', 'ShaderCache',
  'Crashpad', 'VideoDecodeStats', 'Partitions', 'Dictionaries', 'blob_storage', 'SingletonLock', 'SingletonCookie', 'SingletonSocket',
];
const added = (before, dir) => names(dir).filter((n) => !before.includes(n) && !CHROMIUM.includes(n));

const LAYOUTS = [
  ['both folders', (a) => a, 'data', [], []],
  ['the data folder only', (a, b) => ({ data: a.data, home: b.home }), 'data', [], []],
  ['the home only', (a, b) => ({ data: b.data, home: a.home }), 'home', ['.host-data.lock'], []],
];

for (const [label, second, shared, dataAdds, homeAdds] of LAYOUTS) {
  test(`headless first, sharing ${label}: a real Electron main shows the dialog, Quit exits 1 with no store file, and Try Again is held once the headless host is killed`, REAL, async (t) => {
    const { root, folders } = hostRoots('desktop-lock-');
    const A = folders();
    const B = second(A, folders());
    const a = launchHeadless(t, root, { ...A, waitMs: HOLD_WAIT_MS });
    await a.waitFor(SETTLED_RE);
    const before = { data: await settledNames(B.data), home: await settledNames(B.home) };
    const b = desktop(t, B, { waitMs: WAIT_MS });
    await refusedDialog(b, A[shared], 'headless');
    b.answer(1);
    await b.exited;
    assert.strictEqual(b.out.code, 1, b.dump());
    assert.ok(b.said().some((m) => m.started === false), b.dump());
    t.diagnostic(`after a refusal, sharing ${label}: data ${JSON.stringify(names(B.data))} home ${JSON.stringify(names(B.home))}`);
    assert.deepStrictEqual({ data: added(before.data, B.data), home: added(before.home, B.home) }, { data: dataAdds, home: homeAdds });
    assert.strictEqual(a.out.closed, false, 'the headless host still runs');

    const c = desktop(t, B, { waitMs: WAIT_MS });
    const n = await refusedDialog(c, A[shared], 'headless');
    killPid(a.proc.pid, 'SIGKILL');
    await a.exited;
    await tryAgainUntilStarted(c, n);
    assert.ok(c.said().some((m) => m.log && m.log.startsWith(`INFO startup ownership held: data folder ${B.data}, Clodex home ${B.home} (`)), c.dump());
  });

  test(`desktop first, sharing ${label}: a real headless host is refused and names the desktop, and starts once the desktop is killed`, REAL, async (t) => {
    const { root, folders } = hostRoots('desktop-lock-');
    const A = folders();
    const B = second(A, folders());
    const a = desktop(t, A, { waitMs: HOLD_WAIT_MS });
    await a.waitFor(STARTED_RE);
    await refusedHeadless(t, root, B, A[shared]);
    assert.strictEqual(a.out.closed, false, 'the desktop still runs');
    killPid(a.proc.pid, 'SIGKILL');
    await a.exited;
    const c = launchHeadless(t, root, { ...B, waitMs: HOLD_WAIT_MS });
    await c.waitFor(HELD_RE);
  });
}

for (const first of ['desktop', 'headless']) {
  test(`${first} first, sharing neither folder: a real Electron main and a real headless host both hold`, REAL, async (t) => {
    const { root, folders } = hostRoots('desktop-lock-');
    const start = {
      desktop: async () => { const r = desktop(t, folders(), { waitMs: HOLD_WAIT_MS }); await r.waitFor(STARTED_RE); return r; },
      headless: async () => { const r = launchHeadless(t, root, { ...folders(), waitMs: HOLD_WAIT_MS }); await r.waitFor(HELD_RE); return r; },
    };
    const a = await start[first]();
    const b = await start[first === 'desktop' ? 'headless' : 'desktop']();
    assert.deepStrictEqual([a.out.closed, b.out.closed], [false, false]);
  });
}

test('two desktops with different data folders and one home: the second is refused and names the first', REAL, async (t) => {
  const { folders } = hostRoots('desktop-lock-');
  const A = folders();
  const a = desktop(t, A, { waitMs: HOLD_WAIT_MS });
  await a.waitFor(STARTED_RE);
  const b = desktop(t, { data: folders().data, home: A.home }, { waitMs: WAIT_MS });
  await refusedDialog(b, A.home, 'desktop');
  b.answer(1);
  assert.strictEqual((await b.exited).code, 1, b.dump());
});

test('two desktops with one data folder: the loser of the single-instance lock takes no folder lock and shows no dialog', REAL, async (t) => {
  const { folders } = hostRoots('desktop-lock-');
  const A = folders();
  const a = desktop(t, A, { waitMs: HOLD_WAIT_MS });
  await a.waitFor(STARTED_RE);
  const b = desktop(t, A, { waitMs: WAIT_MS });
  await b.exited;
  assert.deepStrictEqual(b.said().filter((m) => m.started !== false), [{ singleInstance: false }], b.dump());
  await a.waitFor(/^CHILD \{"second":true\}$/m);
});

test('hand-over: a take started when the desktop has exited, normally or by SIGKILL, is held inside the desktop\'s own wait', REAL, async (t) => {
  for (const [how, end] of [['app.quit', (a) => a.proc.stdin.write('quit\n')], ['SIGKILL', (a) => killPid(a.proc.pid, 'SIGKILL')]]) {
    const F = hostRoots('desktop-lock-').folders();
    const a = desktop(t, F, { waitMs: HOLD_WAIT_MS });
    await a.waitFor(STARTED_RE);
    const gone = new Promise((resolve) => a.proc.once('exit', (code, signal) => resolve({ code, signal })));
    end(a);
    assert.deepStrictEqual(await gone, how === 'SIGKILL' ? { code: null, signal: 'SIGKILL' } : { code: 0, signal: null }, a.dump());
    const start = Date.now();
    const next = takeHostFolders({ userDataPath: F.data, home: F.home, kind: 'next', version: VERSION, env: { PATH: process.env.PATH }, log: { warn() {} } });
    const ms = Date.now() - start;
    assert.strictEqual(next.ok, true, `${how}: ${JSON.stringify(next)}`);
    next.release();
    const b = desktop(t, F);
    await b.waitFor(STARTED_RE);
    assert.deepStrictEqual(b.dialogs(), []);
    t.diagnostic(`hand-over after ${how}: next take held after ${ms} ms; a second desktop's take ${b.said().find((m) => m.take).ms} ms`);
  }
});

test('loss: a real Electron main whose holder dies and cannot be replaced logs one error line, shows no dialog and exits 1', REAL, async (t) => {
  const F = hostRoots('desktop-lock-').folders();
  const a = desktop(t, F, { waitMs: HOLD_WAIT_MS });
  await a.waitFor(STARTED_RE);
  fs.chmodSync(path.join(F.data, LOCK_FILES.data), 0o444);
  killPid(a.said().find((m) => m.take).holder, 'SIGKILL');
  await a.exited;
  assert.strictEqual(a.out.code, 1, a.dump());
  assert.deepStrictEqual(a.dialogs(), []);
  const errors = a.said().filter((m) => m.log && m.log.startsWith('ERROR'));
  assert.strictEqual(errors.length, 1, a.dump());
  assert.match(errors[0].log, /^ERROR startup folder ownership lost: refusing to start: could not establish ownership of .* \(SQLITE_READONLY: /);
  assert.ok(a.said().some((m) => m.beforeExit), a.dump());
});

test('an unknown answer in a real Electron main: the dialog carries the advice', REAL, async (t) => {
  const F = hostRoots('desktop-lock-').folders();
  fs.writeFileSync(path.join(F.data, LOCK_FILES.data), 'not a lock file');
  const a = desktop(t, F, { waitMs: WAIT_MS });
  const shown = await a.dialog(1);
  assert.ok(shown.dialog.detail.endsWith(UNKNOWN_ADVICE), shown.dialog.detail);
  a.answer(1);
  assert.strictEqual((await a.exited).code, 1, a.dump());
});

test('packed in an asar archive as the shipped app is, a real Electron main takes the folders', REAL, async (t) => {
  const { root, folder, folders } = hostRoots('desktop-lock-');
  const src = folder('src');
  for (const f of ['main.js', 'package.json', 'inspector-guard.js', 'electron-child.js', 'desktop-host-lock.js', 'host-folder-lock.js', 'host-folder-lock-holder.js']) fs.copyFileSync(path.join(REPO, f), path.join(src, f));
  const appPath = path.join(root, 'app.asar');
  await require('@electron/asar').createPackage(src, appPath);
  const a = desktop(t, folders(), { appPath, waitMs: HOLD_WAIT_MS });
  await a.waitFor(STARTED_RE);
  assert.deepStrictEqual(a.dialogs(), []);
  assert.ok(a.said().some((m) => m.take === true && m.holder > 0), a.dump());
});
