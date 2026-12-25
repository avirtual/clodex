'use strict';

const assert = require('node:assert');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mkTmpRoot, mkTmpDirIn } = require('../lib/tmp-roots');
const { until } = require('../lib/poll');
const { killPid } = require('../lib/kill-pid');
const { childSpawnSpec } = require('../../electron-child');
const { liveHolder } = require('../../headless-lock');

const REPO = path.join(__dirname, '..', '..');
const HEADLESS = path.join(REPO, 'headless-main.js');
const KILL_AFTER_MS = 240000;
const WAIT_FOR_MS = 90000;
const CLOSE_AFTER_EXIT_MS = 3000;

function realish(p) {
  const abs = path.resolve(p);
  for (let head = abs; ; head = path.dirname(head)) {
    try { return path.join(fs.realpathSync.native(head), path.relative(head, abs)); } catch {
      if (head === path.dirname(head)) return abs;
    }
  }
}

function userHomes(env) {
  return [...new Set([os.userInfo().homedir, os.homedir(), env.HOME].filter(Boolean))];
}

function realFolders(env = process.env) {
  const out = [];
  for (const home of userHomes(env)) {
    out.push(path.join(home, '.clodex'));
    for (const name of ['clodex', 'Clodex']) {
      out.push(path.join(home, 'Library', 'Application Support', name), path.join(home, '.config', name));
    }
  }
  if (env.XDG_CONFIG_HOME) for (const name of ['clodex', 'Clodex']) out.push(path.join(env.XDG_CONFIG_HOME, name));
  if (env.CLODEX_HOME) out.push(env.CLODEX_HOME);
  if (env.CLODEX_DATA_DIR) out.push(env.CLODEX_DATA_DIR);
  return [...new Set(out.map(realish))];
}

function assertScratchRoots(childEnv, runnerEnv = process.env) {
  const fold = (p) => (process.platform === 'darwin' ? p.toLowerCase() : p);
  for (const name of ['CLODEX_HOME', 'CLODEX_DATA_DIR']) {
    const value = childEnv && childEnv[name];
    if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error(`refusing to start a host: its environment has no absolute ${name}`);
    const root = fold(realish(value));
    for (const real of realFolders(runnerEnv)) {
      if (root === fold(real) || root.startsWith(fold(real) + path.sep)) throw new Error(`refusing to start a host: ${name}=${value} is or lies inside the real folder ${real}`);
    }
  }
}

function backgroundRoots() {
  const { root, folder } = hostRoots('bg-');
  return { root, folders: () => ({ data: folder('d'), home: folder('h') }) };
}

function hostRoots(prefix) {
  const base = mkTmpRoot(prefix);
  const folder = (name) => fs.realpathSync(mkTmpDirIn(base, `${name}-`));
  return { root: fs.realpathSync(base), folder, folders: () => ({ data: folder('data'), home: folder('home') }) };
}

function launch(t, { command, args, env, killAfterMs = KILL_AFTER_MS, runnerEnv = process.env, spawn = childProcess.spawn }) {
  assertScratchRoots(env, runnerEnv);
  const proc = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = { stdout: '', stderr: '', code: null, signal: null, closed: false };
  proc.stdin.on('error', () => {});
  proc.stdout.on('data', (d) => { out.stdout += d; });
  proc.stderr.on('data', (d) => { out.stderr += d; });
  const kill = () => { try { proc.kill('SIGKILL'); } catch {} };
  const timer = setTimeout(kill, killAfterMs);
  const exited = new Promise((resolve, reject) => {
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    const done = (code, signal) => { clearTimeout(timer); Object.assign(out, { code, signal, closed: true }); resolve(out); };
    proc.on('close', done);
    proc.on('exit', (code, signal) => { setTimeout(done, CLOSE_AFTER_EXIT_MS, code, signal).unref(); });
  });
  exited.catch(() => {});
  t.after(kill);
  const dump = () => `(code ${out.code}, signal ${out.signal})\n${out.stdout}\n${out.stderr}`;
  return {
    proc, out, exited, dump,
    async waitFor(re, ms = WAIT_FOR_MS) {
      const seen = () => re.test(out.stdout) || re.test(out.stderr);
      await until(() => seen() || out.closed, ms);
      assert.ok(seen(), `expected ${re} ${dump()}`);
    },
  };
}

function shellStub(root) {
  const file = path.join(root, 'login-shell');
  fs.writeFileSync(file, '#!/bin/sh\nif [ -n "$CLODEX_TEST_ENV_OUT" ]; then env > "$CLODEX_TEST_ENV_OUT"; fi\nprintf __CLODEX_PATH__%s__CLODEX_PATH__ "$PATH"\n', { mode: 0o755 });
  return file;
}

function launchHeadless(t, root, { data, home, waitMs = 400, extra = {}, args = [] }) {
  return launch(t, {
    command: process.execPath, args: [HEADLESS, ...args],
    env: {
      PATH: process.env.PATH, HOME: root, TMPDIR: process.env.TMPDIR || '/tmp', ELECTRON_RUN_AS_NODE: '1',
      CLODEX_HOME: home, CLODEX_DATA_DIR: data, SHELL: shellStub(root), CLODEX_HOST_LOCK_WAIT_MS: String(waitMs),
      ...extra,
    },
  });
}

const askHost = (t, root, F, command, extra = {}) => launchHeadless(t, root, { ...F, extra, args: [command] }).exited;

function reapBackground(t, root, F) {
  t.after(async () => {
    await askHost({ after() {} }, root, F, '--stop');
    const left = liveHolder({ file: path.join(F.data, 'headless.pid') });
    if (left) { try { killPid(left, 'SIGKILL'); } catch {} }
  });
}

function launchHeadlessBackground(t, root, opts) {
  const host = launchHeadless(t, root, { ...opts, args: ['--background'] });
  reapBackground(t, root, { data: opts.data, home: opts.home });
  return host;
}

function launchScript(t, root, { data, home, script, args = [], extra = {} }) {
  return launch(t, {
    command: process.execPath, args: [script, ...args],
    env: { PATH: process.env.PATH, HOME: root, ELECTRON_RUN_AS_NODE: '1', CLODEX_HOME: home, CLODEX_DATA_DIR: data, CLODEX_TEST_REPO: REPO, ...extra },
  });
}

function electronBinary() {
  try {
    const bin = require('electron');
    return typeof bin === 'string' && fs.existsSync(bin) ? bin : null;
  } catch { return null; }
}

const ELECTRON = electronBinary();
const ELECTRON_SKIP = process.platform !== 'darwin' ? 'the desktop app is macOS only' : !ELECTRON ? 'dev Electron binary missing' : false;

function launchElectronChild(t, { data, home, script, appPath = REPO, extra = {} }) {
  const spec = childSpawnSpec({
    execPath: ELECTRON, isPackaged: false, appPath, script,
    env: { PATH: process.env.PATH, HOME: os.homedir(), TMPDIR: process.env.TMPDIR || '/tmp', CLODEX_HOME: home, CLODEX_DATA_DIR: data, CLODEX_TEST_APP: appPath, ...extra },
  });
  return launch(t, spec);
}

module.exports = {
  REPO, HEADLESS, KILL_AFTER_MS, ELECTRON_SKIP,
  assertScratchRoots, realFolders, hostRoots, backgroundRoots, launch, launchHeadless, launchHeadlessBackground, askHost, reapBackground, launchScript, launchElectronChild,
};
