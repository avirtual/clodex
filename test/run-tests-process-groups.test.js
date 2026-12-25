'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { until } = require('./lib/poll');
const { killPid } = require('./lib/kill-pid');
const { skipWithoutPs } = require('./lib/seat-sandbox');

const ROOT = path.join(__dirname, '..');
const WRAPPER = path.join(ROOT, 'scripts', 'clodex-run-tests.js');
const RUNNER = path.join(ROOT, 'scripts', 'run-tests.js');
const GONE_MS = 5000;

const HANG = [
  "'use strict';",
  "const { spawn } = require('child_process');",
  "const fs = require('fs');",
  "const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', CHILD_PID: String(process.pid) };",
  "if (process.env.ORPHAN_JS) spawn(process.execPath, [process.env.ORPHAN_JS], { stdio: 'ignore', env });",
  "else { const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env }); fs.writeFileSync(process.env.PIDS_FILE, JSON.stringify({ child: process.pid, grand: g.pid, wrapperPid: process.env.CLODEX_TEST_WRAPPER_PID || null })); }",
  "if (process.env.CHILD_EXITS === '1') { console.log('TOTALS: 1 pass, 0 fail, 1 tests'); process.exit(0); }",
  'setInterval(() => {}, 1000);',
].join('\n');

const ORPHAN = [
  "'use strict';",
  "const { spawn } = require('child_process');",
  "const fs = require('fs');",
  "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });",
  'g.unref();',
  'fs.writeFileSync(process.env.PIDS_FILE, JSON.stringify({ child: Number(process.env.CHILD_PID), grand: g.pid, orphaner: process.pid, wrapperPid: process.env.CLODEX_TEST_WRAPPER_PID || null }));',
].join('\n');

const PARENT = [
  "'use strict';",
  "const { spawn } = require('child_process');",
  "const fs = require('fs');",
  "const [, , pidFile, bin, ...args] = process.argv;",
  "const err = process.env.CHILD_ERR ? fs.openSync(process.env.CHILD_ERR, 'w') : 'ignore';",
  "const c = spawn(bin, args, { stdio: [process.env.CHILD_STDIN ? 'pipe' : 'ignore', 'ignore', err], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, detached: process.env.DETACH === '1' });",
  'if (process.env.CHILD_STDIN) c.stdin.end(process.env.CHILD_STDIN);',
  'fs.writeFileSync(pidFile, String(c.pid));',
  'setInterval(() => {}, 1000);',
].join('\n');

function alive(pid) {
  try { killPid(pid, 0); return true; } catch { return false; }
}

function cleanEnv(extra) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  for (const k of Object.keys(env)) {
    if (k.startsWith('CLODEX_SUITE_') || k.startsWith('CLODEX_TEST_') || k === 'CLODEX_RUN_TESTS_REEXEC' || k === 'CLODEX_NODE' || k === 'NODE_TEST_CONTEXT') delete env[k];
  }
  return { ...env, ...extra };
}

function mkBox() {
  const root = fs.realpathSync(mkTmpRoot('rt-groups-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'scripts', 'run-tests.js'), HANG);
  fs.writeFileSync(path.join(root, 'hang.js'), HANG);
  fs.writeFileSync(path.join(root, 'parent.js'), PARENT);
  fs.writeFileSync(path.join(root, 'orphan.js'), ORPHAN);
  const pidsFile = path.join(root, 'pids.json');
  const read = () => { try { return JSON.parse(fs.readFileSync(pidsFile, 'utf8')); } catch { return null; } };
  const pids = async () => {
    assert.ok(await until(() => read() !== null, GONE_MS), 'ENTER: the stand-in child started and wrote its pids');
    const got = read();
    assert.ok(alive(got.child) && alive(got.grand), 'ENTER: the stand-in child and its grandchild are both alive');
    return got;
  };
  const started = [];
  const done = () => {
    for (const f of ['pids.json', 'sup.pid', 'runner.pid']) {
      try { started.push(...String(fs.readFileSync(path.join(root, f), 'utf8')).match(/\d+/g).map(Number)); } catch {}
    }
    for (const pid of started) { try { killPid(pid, 'SIGKILL'); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
  };
  const noPsDir = () => {
    const dir = path.join(root, 'no-ps');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ps'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    return dir;
  };
  return { root, pidsFile, pids, done, noPsDir, track: (child) => { if (child.pid > 0) started.push(child.pid); return child; } };
}

const allGone = (list) => until(() => list.every((pid) => !alive(pid)), GONE_MS);

const exited = (child) => new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));

function startWrapper(box, extra = {}) {
  const child = box.track(spawn(process.execPath, [WRAPPER], {
    cwd: box.root,
    env: cleanEnv({ HOME: box.root, CLODEX_HOME: path.join(box.root, '.clodex'), PIDS_FILE: box.pidsFile, ...extra }),
    stdio: ['pipe', 'ignore', 'pipe'],
  }));
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdin.end('{"scope":"full"}');
  return { child, exit: exited(child), stderr: () => stderr };
}

const WRAP = { argv: ['/usr/bin/env'], env: [] };
for (const [sig, extra] of [['SIGTERM', {}], ['SIGHUP', {}], ['SIGTERM', { CLODEX_SEAT_WRAP: JSON.stringify(WRAP) }]]) {
  test(`wrapper: ${sig} to clodex-run-tests ends its runner and the runner's grandchild${extra.CLODEX_SEAT_WRAP ? ', the runner started through a seat wrap' : ''}`, async () => {
    const box = mkBox();
    try {
      const w = startWrapper(box, extra);
      const { child, grand } = await box.pids();
      killPid(w.child.pid, sig);
      assert.ok(await allGone([child, grand]), `the runner (${child}) and its grandchild (${grand}) must both be gone within ${GONE_MS}ms of ${sig}`);
      const end = await w.exit;
      assert.ok(end.code !== 0, `the wrapper did not report success: ${JSON.stringify(end)}`);
    } finally { box.done(); }
  });
}

test('wrapper: a runner that exits on its own leaves no grandchild behind once the wrapper has exited', async () => {
  const box = mkBox();
  try {
    const w = startWrapper(box, { CHILD_EXITS: '1' });
    const end = await w.exit;
    assert.strictEqual(end.code, 0, `ENTER: the wrapper digested the stand-in's green TOTALS: ${w.stderr()}`);
    const { grand } = JSON.parse(fs.readFileSync(box.pidsFile, 'utf8'));
    assert.ok(await allGone([grand]), `the grandchild (${grand}) must be gone within ${GONE_MS}ms of the wrapper's exit`);
  } finally { box.done(); }
});

test('wrapper: a re-exec\'d clodex-run-tests whose parent is SIGKILLed ends its runner and the grandchild and exits', async () => {
  const box = mkBox();
  const wrapperPidFile = path.join(box.root, 'sup.pid');
  try {
    const parent = box.track(spawn(process.execPath, [path.join(box.root, 'parent.js'), wrapperPidFile, process.execPath, WRAPPER], {
      cwd: box.root, stdio: 'ignore',
      env: cleanEnv({ HOME: box.root, CLODEX_HOME: path.join(box.root, '.clodex'), PIDS_FILE: box.pidsFile, CHILD_STDIN: '{"scope":"full"}', CLODEX_RUN_TESTS_REEXEC: '1' }),
    }));
    const { child, grand } = await box.pids();
    const wrapper = Number(fs.readFileSync(wrapperPidFile, 'utf8'));
    assert.ok(alive(wrapper), 'ENTER: the re-exec\'d wrapper is alive under the stand-in parent');
    killPid(parent.pid, 'SIGKILL');
    assert.ok(await allGone([wrapper, child, grand]), `the wrapper (${wrapper}), its runner (${child}) and the grandchild (${grand}) must all be gone within ${GONE_MS}ms of the parent's death`);
  } finally { box.done(); }
});

test('wrapper: requiring clodex-run-tests as a module installs no exit or signal listener', () => {
  const PROBE = [
    "const names = ['exit', 'SIGTERM', 'SIGINT', 'SIGHUP'];",
    'const before = Object.fromEntries(names.map((n) => [n, process.listenerCount(n)]));',
    'require(process.argv[1]);',
    'const after = Object.fromEntries(names.map((n) => [n, process.listenerCount(n)]));',
    'console.log(JSON.stringify({ before, after }));',
  ].join('\n');
  const r = require('node:child_process').spawnSync(process.execPath, ['-e', PROBE, WRAPPER], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', env: cleanEnv({}),
  });
  assert.strictEqual(r.status, 0, `ENTER: the probe ran: ${r.stderr}`);
  const got = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.deepStrictEqual(got.after, got.before,
    'a host that requires the wrapper for its exports (team-tickets, own-test-selection) must not inherit the handlers that exit the process on a signal');
});

test('supervisor: SIGTERM to run-tests --supervise-run ends node --test and its file child', async (t) => {
  if (skipWithoutPs(t)) return;
  const box = mkBox();
  try {
    const sup = box.track(spawn(process.execPath, [RUNNER, '--supervise-run', path.join(box.root, 'marker'), '600000', '3000', path.join(box.root, 'hang.js')], {
      cwd: box.root, stdio: 'ignore', env: cleanEnv({ PIDS_FILE: box.pidsFile }),
    }));
    const supExit = exited(sup);
    const { child, grand } = await box.pids();
    killPid(sup.pid, 'SIGTERM');
    assert.ok(await allGone([child, grand]), `node --test (${child}) and its file child (${grand}) must both be gone within ${GONE_MS}ms`);
    const end = await supExit;
    assert.strictEqual(end.signal, 'SIGTERM', 'the supervisor ends by the signal it was given, as its parent expects');
  } finally { box.done(); }
});

test('supervisor: when its parent is SIGKILLed the supervisor ends its tree and exits', async (t) => {
  if (skipWithoutPs(t)) return;
  const box = mkBox();
  const supPidFile = path.join(box.root, 'sup.pid');
  try {
    const parent = box.track(spawn(process.execPath, [path.join(box.root, 'parent.js'), supPidFile, process.execPath, RUNNER, '--supervise-run', path.join(box.root, 'marker'), '600000', '3000', path.join(box.root, 'hang.js')], {
      cwd: box.root, stdio: 'ignore', env: cleanEnv({ PIDS_FILE: box.pidsFile }),
    }));
    const { child, grand } = await box.pids();
    const sup = Number(fs.readFileSync(supPidFile, 'utf8'));
    assert.ok(alive(sup), 'ENTER: the supervisor is alive under the stand-in parent');
    killPid(parent.pid, 'SIGKILL');
    assert.ok(await allGone([sup, child, grand]), `the supervisor (${sup}), node --test (${child}) and its file child (${grand}) must all be gone within ${GONE_MS}ms`);
  } finally { box.done(); }
});

for (const [how, noPs, orphan] of [['ps usable', false, false], ['ps unusable, as under a seat sandbox', true, false], ['ps usable, the grandchild orphaned to pid 1 by a double fork', false, true]]) {
  test(`supervisor: when the wrapper named by CLODEX_TEST_WRAPPER_PID is SIGKILLed the supervisor ends its group, its own parent still alive (${how})`, async () => {
    const box = mkBox();
    try {
      const wrapper = box.track(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: cleanEnv({}) }));
      const env = cleanEnv({ PIDS_FILE: box.pidsFile, CLODEX_TEST_WRAPPER_PID: String(wrapper.pid) });
      if (noPs) env.PATH = `${box.noPsDir()}${path.delimiter}${env.PATH}`;
      if (orphan) env.ORPHAN_JS = path.join(box.root, 'orphan.js');
      const sup = box.track(spawn(process.execPath, [RUNNER, '--supervise-run', path.join(box.root, 'marker'), '600000', '3000', path.join(box.root, 'hang.js')], {
        cwd: box.root, stdio: 'ignore', env, detached: true,
      }));
      const { child, grand, orphaner, wrapperPid } = await box.pids();
      assert.strictEqual(wrapperPid, null, 'ENTER: node --test does not inherit CLODEX_TEST_WRAPPER_PID');
      if (orphan) assert.ok(await until(() => !alive(orphaner), GONE_MS), 'ENTER: the grandchild\'s parent has exited, so no parent-pid walk from the supervisor reaches it');
      assert.ok(alive(sup.pid), 'ENTER: the supervisor is alive while the wrapper it watches is');
      killPid(wrapper.pid, 'SIGKILL');
      assert.ok(await allGone([sup.pid, child, grand]), `the supervisor (${sup.pid}), node --test (${child}) and its file child (${grand}) must all be gone within ${GONE_MS}ms of the wrapper's death`);
    } finally { box.done(); }
  });
}

test('lock waiter: a run queued for the suite lock leaves the queue and exits non-zero when its parent pid changes', async () => {
  const box = mkBox();
  const runnerPidFile = path.join(box.root, 'runner.pid');
  const errFile = path.join(box.root, 'runner.err');
  try {
    for (const f of ['run-tests.js', 'test-escapes.js']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(box.root, 'scripts', f));
    fs.writeFileSync(path.join(box.root, 'stub.test.js'), "require('node:test').test('stub', () => {});\n");
    const lock = path.join(box.root, '.test-digest.lock');
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    const parent = box.track(spawn(process.execPath, [path.join(box.root, 'parent.js'), runnerPidFile, process.execPath, path.join(box.root, 'scripts', 'run-tests.js')], {
      cwd: box.root, stdio: 'ignore',
      env: cleanEnv({ DETACH: '1', CHILD_ERR: errFile, CLODEX_TEST_LOCK_WAIT_MS: '600000', CLODEX_TEST_LOCK_NOTE_FD: '2' }),
    }));
    const queue = `${lock}.queue`;
    assert.ok(await until(() => fs.existsSync(queue) && fs.readdirSync(queue).length > 0, GONE_MS), 'ENTER: the runner joined the suite queue behind the held lock');
    const runner = Number(fs.readFileSync(runnerPidFile, 'utf8'));
    assert.ok(alive(runner), 'ENTER: the queued runner is alive');
    killPid(parent.pid, 'SIGKILL');
    assert.ok(await allGone([runner]), `the queued runner (${runner}) must be gone within ${GONE_MS}ms of its parent's death`);
    assert.strictEqual(fs.readFileSync(path.join(lock, 'pid'), 'utf8'), String(process.pid), 'the lock was never taken');
    assert.ok(!fs.existsSync(queue), 'the runner left the queue');
    const err = fs.readFileSync(errFile, 'utf8');
    assert.match(err, /^run-tests: the process that started this run is gone \(its parent pid changed\); left the suite queue without taking the lock$/m,
      'the runner refused through die(), which exits 1, rather than taking the lock or waiting on');
    assert.ok(!/TOTALS:/.test(err), 'and ran nothing');
  } finally { box.done(); }
});
