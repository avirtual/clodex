#!/usr/bin/env node
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const TERMINALS = 40;
const ROOT = path.join(__dirname, '..');
const EXIT_WAIT_MS = 10000;
const CHILD_TIMEOUT_MS = 120000;
const HDIUTIL_TIMEOUT_MS = 60000;
const BLIND_EXIT = 4;

function parseHandles(lsofText) {
  const lines = String(lsofText).split('\n');
  return {
    ptmx: lines.filter((l) => /\s\/dev\/(pts\/)?ptmx$/.test(l)).length,
    ttys: lines.filter((l) => / \/dev\/ttys\d+$/.test(l)).length,
    kqueue: lines.filter((l) => /\bKQUEUE\b/.test(l)).length,
  };
}

function grew(before, after) {
  return after.ptmx > before.ptmx || after.kqueue > before.kqueue;
}

function verdict({ idle, held, before, after }) {
  if (held.ptmx < idle.ptmx + 1) return 'BLIND';
  return grew(before, after) ? 'LEAK' : 'ok';
}

function handles() {
  const out = execFileSync('lsof', ['-p', String(process.pid), '-n', '-P'], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
  return parseHandles(out);
}

function settle(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startShell(pty, script) {
  return pty.spawn('/bin/sh', ['-c', script], { name: 'xterm', cols: 80, rows: 24, cwd: '/', env: { PATH: '/usr/bin:/bin', TERM: 'xterm' } });
}

async function readWhileHeld(pty) {
  const p = startShell(pty, 'sleep 5');
  p.onData(() => {});
  const exited = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`control terminal did not exit within ${EXIT_WAIT_MS}ms`)), EXIT_WAIT_MS);
    p.onExit(() => {
      clearTimeout(timer);
      resolve();
    });
  });
  try {
    await settle(300);
    return handles();
  } finally {
    p.kill();
    await exited;
  }
}

function oneTerminal(pty) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`terminal did not exit within ${EXIT_WAIT_MS}ms`)), EXIT_WAIT_MS);
    const p = startShell(pty, 'exit 0');
    p.onData(() => {});
    p.onExit(({ exitCode, signal }) => {
      clearTimeout(timer);
      if (exitCode === 0) resolve();
      else reject(new Error(`/bin/sh -c 'exit 0' ended with exit code ${exitCode}${signal ? ` signal ${signal}` : ''}`));
    });
  });
}

async function count(moduleDir) {
  let pty;
  try {
    pty = require(moduleDir);
  } catch (e) {
    console.error(`pty leak probe: could not load node-pty from ${moduleDir}: ${e && e.stack || e}`);
    return 3;
  }
  await oneTerminal(pty);
  await settle(300);
  const idle = handles();
  const held = await readWhileHeld(pty);
  await settle(300);
  const before = handles();
  for (let i = 0; i < TERMINALS; i++) await oneTerminal(pty);
  await settle(500);
  const after = handles();
  const runtime = process.versions.electron ? `electron ${process.versions.electron}` : `node ${process.versions.node}`;
  const result = verdict({ idle, held, before, after });
  if (result === 'BLIND') {
    console.log(`pty leak probe: BLIND — a live terminal did not show up in the handle list (ptmx ${idle.ptmx} -> ${held.ptmx} while it was open) under ${runtime} (${moduleDir})`);
    return BLIND_EXIT;
  }
  console.log(`pty leak probe: ${result} — ${TERMINALS} terminals under ${runtime}, /dev/ptmx ${before.ptmx} -> ${after.ptmx}, kqueue ${before.kqueue} -> ${after.kqueue}, ttys ${before.ttys} -> ${after.ttys} (${moduleDir})`);
  return result === 'ok' ? 0 : 1;
}

function runCount(exe, moduleDir) {
  const res = spawnSync(exe, [__filename, '--count', moduleDir], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'inherit',
    timeout: CHILD_TIMEOUT_MS,
  });
  if (res.error) {
    console.error(`pty leak probe: could not start ${exe}: ${res.error.message}`);
    return 2;
  }
  if (res.signal) {
    console.error(`pty leak probe: ${exe} died by ${res.signal}${res.signal === 'SIGTERM' ? ` (timeout after ${CHILD_TIMEOUT_MS}ms)` : ''}`);
    return 2;
  }
  return res.status;
}

function probeDevTree() {
  const electron = require(path.join(ROOT, 'node_modules', 'electron'));
  return runCount(electron, path.join(ROOT, 'node_modules', 'node-pty'));
}

function probeDmg(dmg) {
  if (!dmg || !fs.existsSync(dmg)) {
    console.error(`pty leak probe: no such file: ${dmg}`);
    return 2;
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clodex-ptyleak-'));
  const mnt = path.join(work, 'mnt');
  fs.mkdirSync(mnt);
  let mounted = false;
  try {
    const attach = spawnSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-noverify', '-mountpoint', mnt, dmg], { encoding: 'utf8', timeout: HDIUTIL_TIMEOUT_MS });
    if (attach.status !== 0) {
      console.error(`pty leak probe: could not mount ${dmg}\n${attach.stderr || attach.error && attach.error.message || ''}`);
      return 2;
    }
    mounted = true;
    const apps = fs.readdirSync(mnt).filter((n) => n.endsWith('.app'));
    if (apps.length !== 1) {
      console.error(`pty leak probe: expected exactly one .app in ${dmg}, found ${apps.length}`);
      return 2;
    }
    const app = path.join(mnt, apps[0]);
    const exes = fs.readdirSync(path.join(app, 'Contents', 'MacOS'));
    if (exes.length !== 1) {
      console.error(`pty leak probe: expected exactly one executable in ${apps[0]}/Contents/MacOS, found ${exes.length}`);
      return 2;
    }
    const exe = path.join(app, 'Contents', 'MacOS', exes[0]);
    return runCount(exe, path.join(app, 'Contents', 'Resources', 'app.asar', 'node_modules', 'node-pty'));
  } finally {
    if (mounted) spawnSync('hdiutil', ['detach', mnt, '-force'], { stdio: 'ignore', timeout: HDIUTIL_TIMEOUT_MS });
    try {
      fs.rmSync(work, { recursive: true, force: true });
    } catch (e) {
      console.error(`pty leak probe: left ${work} behind: ${e.message}`);
    }
  }
}

function usage() {
  console.error('usage: node scripts/pty-leak-probe.js            (the dev tree, under node_modules/electron)\n       node scripts/pty-leak-probe.js --dmg <path/to.dmg>  (the packaged app, under its own Electron)');
  return 2;
}

async function main(argv) {
  if (argv[0] === '--count') return count(argv[1]);
  if (argv[0] === '--dmg') return probeDmg(argv[1]);
  if (argv.length === 0) return probeDevTree();
  return usage();
}

module.exports = { TERMINALS, parseHandles, grew, verdict, count, probeDevTree, probeDmg, main };

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    console.error(`pty leak probe: ${e && e.stack || e}`);
    process.exit(2);
  });
}
