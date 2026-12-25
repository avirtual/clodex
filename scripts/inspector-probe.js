'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const { ALLOW_ENV } = require('../inspector-guard');
const { childSpawnSpec } = require('../electron-child');

const DEADLINE_MS = 30000;
const EXIT_GRACE_MS = 5000;
const LISTENING = /Debugger listening on ws:\/\/127\.0\.0\.1:(\d+)\//;
const DEVTOOLS_LISTENING = /DevTools listening on ws:\/\/127\.0\.0\.1:\d+\//;

const CHILD = `'use strict';
exports.run = ({ app }) => {
  const dir = process.env.CLODEX_PROBE_DATA;
  app.setPath('userData', dir);
  app.setPath('sessionData', dir);
  if (app.dock) app.dock.hide();
  process.debugPort = 0;
  const say = (o) => process.stdout.write('PROBE ' + JSON.stringify(o) + '\\n');
  process.stdin.on('data', () => app.exit(0));
  app.whenReady().then(() => {
    const guarded = process.listenerCount('SIGUSR1') > 0;
    if (guarded) process.on('SIGUSR1', () => setImmediate(() => say({ signalled: true, url: require('node:inspector').url() || null })));
    const env = require('node:child_process').execFileSync('/usr/bin/env', { encoding: 'utf8' });
    say({ ready: true, guarded, packaged: app.isPackaged, childSeesAllow: env.includes('${ALLOW_ENV}') });
  });
};
`;

function listeningPorts(pid) {
  const r = spawnSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' });
  if (r.error) throw r.error;
  return r.stdout.split('\n').filter((l) => l.startsWith('n')).map((l) => Number(l.slice(l.lastIndexOf(':') + 1)));
}

function probeOnce({ execPath, isPackaged, allow = false, args = [], nodeOptions = null, specFor = childSpawnSpec, graceMs = EXIT_GRACE_MS }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clodex-inspector-probe-'));
  const script = path.join(work, 'probe-child.js');
  fs.writeFileSync(script, CHILD);
  const env = { ...process.env, CLODEX_PROBE_DATA: path.join(work, 'data') };
  delete env[ALLOW_ENV];
  delete env.NODE_OPTIONS;
  if (allow) env[ALLOW_ENV] = '1';
  if (nodeOptions) env.NODE_OPTIONS = nodeOptions;
  const spec = specFor({ execPath, isPackaged, appPath: ROOT, script, extraArgs: args, env });

  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, { env: spec.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const result = { ready: null, signalled: null, ports: null, alive: null, stderr: '', timedOut: false };
    let stdout = '';
    let seen = 0;
    const timer = setTimeout(() => { result.timedOut = true; child.kill('SIGKILL'); }, DEADLINE_MS);
    const settle = () => {
      if (result.ports) return;
      result.ports = listeningPorts(child.pid);
      result.alive = child.exitCode === null && child.signalCode === null;
      child.stdin.write('quit\n');
    };
    const settleIfOpened = () => {
      if (result.ready && !result.ready.guarded && LISTENING.test(result.stderr)) settle();
    };
    let grace = null;
    child.on('exit', () => {
      grace = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, graceMs);
    });
    child.stdin.on('error', () => {});
    child.stdout.on('data', (d) => {
      stdout += d;
      const lines = stdout.split('\n').slice(0, -1);
      for (const line of lines.slice(seen)) {
        if (!line.startsWith('PROBE ')) continue;
        const msg = JSON.parse(line.slice(6));
        if (msg.ready) { result.ready = msg; child.kill('SIGUSR1'); settleIfOpened(); }
        if (msg.signalled) { result.signalled = msg; settle(); }
      }
      seen = lines.length;
    });
    child.stderr.on('data', (d) => {
      result.stderr += d;
      settleIfOpened();
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({ ...result, code, signal });
    });
  }).finally(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }));
}

const closedAndAlive = (r, { isPackaged }) => r.alive === true && r.ports.length === 0 && !LISTENING.test(r.stderr)
  && r.signalled !== null && r.signalled.url === null && r.code === 0 && r.ready.packaged === isPackaged;

const remoteDebuggingRefused = (r) => r.code === 1 && !r.ready
  && r.stderr.includes('clodex: refusing to start with a browser remote-debugging flag')
  && !DEVTOOLS_LISTENING.test(r.stderr);

const CASES = [
  {
    name: 'SIGUSR1 opens no port and the process survives',
    opts: {},
    want: closedAndAlive,
  },
  {
    name: `SIGUSR1 opens the inspector when ${ALLOW_ENV}=1, and children do not inherit it`,
    opts: { allow: true },
    want: (r, { isPackaged }) => {
      const m = LISTENING.exec(r.stderr);
      return r.alive === true && !!m && r.ports.includes(Number(m[1])) && r.ready.childSeesAllow === false && r.code === 0 && r.ready.packaged === isPackaged;
    },
  },
  {
    name: '--inspect is refused',
    opts: { args: ['--inspect=0'] },
    want: (r, { isPackaged }) => r.code === 1 && !r.ready && r.stderr.includes('clodex: refusing to start') && !(isPackaged && LISTENING.test(r.stderr)),
  },
  {
    name: 'NODE_OPTIONS=--inspect is refused, or ignored by the packaged app',
    opts: { nodeOptions: '--inspect=0' },
    want: (r, { isPackaged }) => (isPackaged ? closedAndAlive(r, { isPackaged }) : r.code === 1 && !r.ready && r.stderr.includes('clodex: refusing to start')),
  },
  {
    name: '--remote-debugging-port is refused before Chromium opens a port',
    opts: { args: ['--remote-debugging-port=0'] },
    want: remoteDebuggingRefused,
  },
  {
    name: '--remote-debugging-pipe is refused',
    opts: { args: ['--remote-debugging-pipe'] },
    want: remoteDebuggingRefused,
  },
  {
    name: `--remote-debugging-port works when ${ALLOW_ENV}=1`,
    opts: { allow: true, args: ['--remote-debugging-port=0'] },
    want: (r) => r.alive === true && DEVTOOLS_LISTENING.test(r.stderr) && r.code === 0,
  },
];

async function runCase(c, target) {
  const result = await probeOnce({ ...target, ...c.opts });
  return { ok: c.want(result, target) === true, result };
}

function devTarget() {
  return { execPath: require(path.join(ROOT, 'node_modules', 'electron')), isPackaged: false };
}

function appTarget(appPath) {
  const dir = path.join(appPath, 'Contents', 'MacOS');
  const exes = fs.readdirSync(dir);
  if (exes.length !== 1) throw new Error(`expected exactly one executable in ${dir}, found ${exes.length}`);
  return { execPath: path.join(dir, exes[0]), isPackaged: true };
}

async function withTarget(arg, fn) {
  if (!arg) return fn(devTarget());
  if (!arg.endsWith('.dmg')) return fn(appTarget(path.resolve(arg)));
  const mnt = fs.mkdtempSync(path.join(os.tmpdir(), 'clodex-dmginspector-'));
  try {
    execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-noverify', '-mountpoint', mnt, arg], { stdio: ['ignore', 'ignore', 'inherit'] });
    const apps = fs.readdirSync(mnt).filter((f) => f.endsWith('.app'));
    if (apps.length !== 1) throw new Error(`expected exactly one .app in ${arg}, found ${apps.length}`);
    return await fn(appTarget(path.join(mnt, apps[0])));
  } finally {
    spawnSync('hdiutil', ['detach', mnt, '-force'], { stdio: 'ignore' });
    try { fs.rmdirSync(mnt); }
    catch (e) { console.error(`could not detach and remove ${mnt}: ${e.message}`); }
  }
}

async function main(arg) {
  const failed = await withTarget(arg, async (target) => {
    console.log(`inspector probe: ${target.execPath}`);
    let bad = 0;
    for (const c of CASES) {
      const { ok, result } = await runCase(c, target);
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.name}`);
      if (!ok) { bad++; console.log(JSON.stringify(result, null, 2)); }
    }
    return bad;
  });
  if (failed) process.exitCode = 1;
}

module.exports = { CASES, probeOnce, runCase, devTarget, withTarget };

if (require.main === module) {
  main(process.argv[2]).catch((e) => { console.error(`inspector probe: ${e.message}`); process.exitCode = 1; });
}
