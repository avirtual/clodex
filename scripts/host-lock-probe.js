'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const { childSpawnSpec } = require('../electron-child');
const { withTarget } = require('./inspector-probe');

const DEADLINE_MS = 30000;
const EXIT_GRACE_MS = 5000;
const OVERRIDE_VAR = 'CLODEX_HOST_LOCK';

const CHILD = `'use strict';
exports.run = ({ app }) => {
  const path = require('node:path');
  const data = process.env.CLODEX_DATA_DIR;
  const home = process.env.CLODEX_HOME;
  app.setPath('userData', data);
  app.setPath('sessionData', data);
  if (app.dock) app.dock.hide();
  const say = (o) => process.stdout.write('PROBE ' + JSON.stringify(o) + '\\n');
  const alive = (pid) => { if (!(pid > 0)) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
  let held = null;
  const commands = {
    take: () => {
      const lock = require(path.join(app.getAppPath(), 'host-folder-lock.js'));
      const r = lock.takeHostFolders({ userDataPath: data, home, kind: 'probe', version: '0', timeoutMs: Number(process.env.CLODEX_PROBE_LOCK_WAIT_MS) || undefined });
      if (r.release) held = r;
      const holderPid = r.holderPid ? r.holderPid() : 0;
      say({ ok: r.ok, why: r.why, degraded: r.degraded, code: r.code, message: r.message, holderPid, holderAlive: alive(holderPid) });
    },
    release: () => {
      const had = !!held;
      if (held) held.release();
      held = null;
      say({ released: had });
    },
  };
  let buf = '';
  process.stdin.on('data', (d) => {
    buf += d;
    const lines = buf.split('\\n');
    buf = lines.pop();
    for (const line of lines) {
      try { commands[line](); } catch (e) { say({ error: String((e && e.message) || e) }); }
    }
  });
  process.stdin.on('end', () => app.exit(0));
};
`;

function startHost({ spec, deadlineMs, graceMs }) {
  const child = spawn(spec.command, spec.args, { env: spec.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = [];
  let out = '';
  let stderr = '';
  let gone = null;
  const timer = setTimeout(() => child.kill('SIGKILL'), deadlineMs);
  const fail = () => { while (waiting.length) waiting.shift()({ error: gone, stderr: stderr.slice(-2000) }); };
  let grace = null;
  child.on('exit', () => {
    grace = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, graceMs);
  });
  const closed = new Promise((resolve) => {
    const end = (why) => {
      clearTimeout(timer);
      clearTimeout(grace);
      gone = gone || why;
      fail();
      resolve();
    };
    child.on('error', (e) => end(`the process could not be started: ${e.message}`));
    child.on('close', (code, signal) => end(`the process ended (${signal || code}) without an answer`));
  });
  child.stdin.on('error', () => {});
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdout.on('data', (d) => {
    out += d;
    const lines = out.split('\n');
    out = lines.pop();
    for (const line of lines) {
      if (line.startsWith('PROBE ') && waiting.length) waiting.shift()(JSON.parse(line.slice(6)));
    }
  });
  return {
    ask: (command) => new Promise((resolve) => {
      waiting.push(resolve);
      if (gone) fail();
      else child.stdin.write(`${command}\n`);
    }),
    kill: () => { child.kill('SIGKILL'); return closed; },
  };
}

const held = (a) => a.ok === true && !a.degraded && a.holderPid > 0 && a.holderAlive === true;
const busy = (a) => a.ok === false && a.why === 'busy' && !a.degraded;

async function runProbe({ target, specFor, env, deadlineMs = DEADLINE_MS, graceMs = EXIT_GRACE_MS, lockWaitMs = 0, log = console.log }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clodex-hostlock-probe-'));
  const hosts = [];
  let failed = 0;
  try {
    const script = path.join(work, 'probe-child.js');
    fs.writeFileSync(script, CHILD);
    const childEnv = { ...env, CLODEX_DATA_DIR: path.join(work, 'data'), CLODEX_HOME: path.join(work, 'home') };
    delete childEnv[OVERRIDE_VAR];
    delete childEnv.NODE_OPTIONS;
    childEnv.CLODEX_PROBE_LOCK_WAIT_MS = String(lockWaitMs);
    const spec = specFor
      ? specFor({ script, env: childEnv })
      : childSpawnSpec({ ...target, appPath: ROOT, script, env: childEnv });
    const start = () => {
      const host = startHost({ spec, deadlineMs, graceMs });
      hosts.push(host);
      return host;
    };
    const check = (name, ok, detail) => {
      log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
      if (!ok) { failed++; log(`     ${JSON.stringify(detail)}`); }
    };

    const first = start();
    const a = await first.ask('take');
    check('a host takes the data folder and the home, with a live holder', held(a), a);

    const second = start();
    const b = await second.ask('take');
    check('a second process on the same folders is answered busy', held(a) && busy(b), b);

    const released = await first.ask('release');
    const c = await second.ask('take');
    check('after release(), a new take is held', released.released === true && held(c), c);

    await second.kill();
    const third = start();
    const d = await third.ask('take');
    check('after SIGKILL of the holding process, a new take is held', held(c) && held(d), d);
  } finally {
    await Promise.all(hosts.map((h) => h.kill()));
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
  return failed;
}

async function main(arg) {
  const failed = await withTarget(arg, (target) => {
    console.log(`host lock probe: ${target.execPath}`);
    return runProbe({ target, env: { ...process.env } });
  });
  if (failed) process.exitCode = 1;
}

module.exports = { runProbe };

if (require.main === module) {
  main(process.argv[2]).catch((e) => { console.error(`host lock probe: ${e.message}`); process.exitCode = 1; });
}
