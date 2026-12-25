'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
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
  const failed = await runProbe({ specFor: underNode(appPath, seen), log: (l) => lines.push(l), lockWaitMs: 500, ...opts });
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
