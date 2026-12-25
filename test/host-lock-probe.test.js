'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { runProbe } = require('../scripts/host-lock-probe');

const ROOT = path.join(__dirname, '..');
const MODULE = 'host-folder-lock.js';
const HOLDER = 'host-folder-lock-holder.js';

const underNode = (appPath, seen) => ({ script, env }) => {
  if (seen) seen.push(env);
  const boot = `require(${JSON.stringify(script)}).run({ app: { getAppPath: () => ${JSON.stringify(appPath)}, setPath() {}, exit: (c) => process.exit(c) } })`;
  return { command: process.execPath, args: ['-e', boot], env };
};

function appWith(holderSource) {
  const dir = mkTmpRoot('host-lock-probe-app-');
  fs.copyFileSync(path.join(ROOT, MODULE), path.join(dir, MODULE));
  if (holderSource !== null) fs.writeFileSync(path.join(dir, HOLDER), holderSource);
  return dir;
}

async function probe(appPath, opts = {}) {
  const lines = [];
  const seen = [];
  const failed = await runProbe({ specFor: underNode(appPath, seen), log: (l) => lines.push(l), lockWaitMs: 500, env: { ...process.env }, ...opts });
  return { failed, lines, seen, verdicts: lines.filter((l) => !l.startsWith(' ')).map((l) => l.slice(0, 4).trim()) };
}

test('the probe passes the real lock and holder, on temp folders, with the operator override removed', async () => {
  const r = await probe(ROOT, { env: { ...process.env, CLODEX_HOST_LOCK: 'off', CLODEX_HOME: '/nonexistent-home', CLODEX_DATA_DIR: '/nonexistent-data' } });
  assert.deepStrictEqual(r.verdicts, ['ok', 'ok', 'ok', 'ok'], r.lines.join('\n'));
  assert.strictEqual(r.failed, 0);
  const [env] = r.seen;
  assert.strictEqual('CLODEX_HOST_LOCK' in env, false);
  assert.ok(!env.CLODEX_HOME.startsWith('/nonexistent') && !env.CLODEX_DATA_DIR.startsWith('/nonexistent'));
});

test('a holder script that cannot be read gives FAIL', async () => {
  const r = await probe(appWith(null));
  assert.deepStrictEqual(r.verdicts, ['FAIL', 'FAIL', 'FAIL', 'FAIL'], r.lines.join('\n'));
  assert.strictEqual(r.failed, 4);
  assert.match(r.lines[1], /HOLDER_EXIT/);
});

test('a runtime without node:sqlite gives FAIL on the degraded answer', async () => {
  const r = await probe(appWith(`const Module = require('module');
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'node:sqlite') throw new Error('No such built-in module: node:sqlite');
  return load.call(this, request, ...rest);
};
require(${JSON.stringify(path.join(ROOT, HOLDER))});
`));
  assert.deepStrictEqual(r.verdicts, ['FAIL', 'FAIL', 'FAIL', 'FAIL'], r.lines.join('\n'));
  assert.match(r.lines[1], /"degraded":"unsupported"/);
});

test('a holder that lets a second process in fails the busy check', async () => {
  const r = await probe(appWith(`process.stdout.write('{"state":"held"}\\n');
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
`));
  assert.deepStrictEqual(r.verdicts, ['ok', 'FAIL', 'ok', 'ok'], r.lines.join('\n'));
  assert.strictEqual(r.failed, 1);
});

test('a process that outlives the child and holds its pipes does not hang the probe', { timeout: 60000 }, async (t) => {
  const pidFile = path.join(mkTmpRoot('host-lock-probe-pids-'), 'pids');
  const pids = () => (fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number) : []);
  t.after(() => { for (const pid of pids()) { try { process.kill(pid, 'SIGKILL'); } catch {} } });
  const specFor = ({ script, env }) => {
    const spec = underNode(ROOT)({ script, env });
    const leave = `const g = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 45000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
require('node:fs').appendFileSync(${JSON.stringify(pidFile)}, g.pid + '\\n');
`;
    return { ...spec, args: ['-e', leave + spec.args[1]] };
  };
  const r = await probe(ROOT, { specFor, graceMs: 50 });
  assert.deepStrictEqual(r.verdicts, ['ok', 'ok', 'ok', 'ok'], r.lines.join('\n'));
  assert.strictEqual(pids().length, 3);
  for (const pid of pids()) assert.doesNotThrow(() => process.kill(pid, 0));
});

test('the script exits 1 when a check fails', () => {
  const root = mkTmpRoot('host-lock-probe-cli-');
  const bin = path.join(root, 'Fake.app', 'Contents', 'MacOS');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'Fake'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'host-lock-probe.js'), path.join(root, 'Fake.app')], {
    encoding: 'utf8',
    timeout: 60000,
    killSignal: 'SIGKILL',
    env: { ...process.env, CLODEX_HOME: path.join(root, 'home'), CLODEX_DATA_DIR: path.join(root, 'data'), ELECTRON_RUN_AS_NODE: '1' },
  });
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.strictEqual(r.stdout.split('\n').filter((l) => l.startsWith('FAIL ')).length, 4, r.stdout);
});
