'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWirescopeSupervisor } = require('../wirescope-supervisor');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { usableIdentity: realUsableIdentity } = require('../headless-lock');

const ME = process.pid;

function linuxSup({ environ, platform = 'linux' }) {
  const userData = mkTmpRoot('ws-linux-');
  const src = mkTmpRoot('ws-src-');
  fs.writeFileSync(path.join(src, 'logproxy.py'), '# stub\n');
  const calls = [];
  const exec = (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === 'lsof') return `${ME}\n`;
    throw Object.assign(new Error('ps: unsupported option -E'), { status: 1 });
  };
  const reads = [];
  const readProcEnviron = (pid) => {
    reads.push(pid);
    if (environ instanceof Error) throw environ;
    return Buffer.from(environ.split('$UD').join(userData));
  };
  const settings = { proxyEnabled: true, proxyUrl: 'http://127.0.0.1:7800', wirescopePort: 7800, wirescopeDir: src };
  const { WirescopeSupervisor } = createWirescopeSupervisor({
    log: () => {},
    ProxyClient: { probe: async () => { throw new Error('down'); } },
    getUiSettings: () => ({ get: () => settings }),
    getUserDataPath: () => userData,
    isPackaged: () => false,
    exec,
    processIdentity: (pid) => `boot:${pid}`,
    processCmdline: () => null,
    usableIdentity: (id) => realUsableIdentity(id, 'linux'),
    platform,
    readProcEnviron,
  });
  return { sup: new WirescopeSupervisor(), calls, reads };
}

test('linux reclaim: WARMTH_DB read from a NUL-separated /proc environ is re-adopted without ps', () => {
  const { sup, calls, reads } = linuxSup({
    environ: 'PATH=/usr/bin\0LOG_DIR=$UD/wirescope/logs\0WARMTH_DB=$UD/wirescope/warmth.sqlite\0HOME=/root\0',
  });
  assert.strictEqual(sup._reclaimPidFile(7800), ME);
  assert.strictEqual(JSON.parse(fs.readFileSync(sup._pidFile(), 'utf8')).pid, ME);
  assert.deepStrictEqual(reads, [ME]);
  assert.deepStrictEqual(calls.map((c) => c.cmd), ['lsof']);
});

test('linux reclaim: an environ without WARMTH_DB is not adopted', () => {
  const { sup, reads } = linuxSup({ environ: 'PATH=/usr/bin\0LOG_DIR=$UD/wirescope/logs\0' });
  assert.strictEqual(sup._reclaimPidFile(7800), null);
  assert.deepStrictEqual(reads, [ME]);
  assert.ok(!fs.existsSync(sup._pidFile()));
});

test('linux reclaim: an unreadable environ is "cannot tell" and leaves no record', () => {
  const { sup, reads } = linuxSup({ environ: Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }) });
  assert.strictEqual(sup._reclaimPidFile(7800), null);
  assert.deepStrictEqual(reads, [ME]);
  assert.ok(!fs.existsSync(sup._pidFile()));
});

test('darwin reclaim: the /proc reader is never consulted', () => {
  const { sup, calls, reads } = linuxSup({ environ: 'WARMTH_DB=$UD/wirescope/warmth.sqlite\0', platform: 'darwin' });
  assert.strictEqual(sup._reclaimPidFile(7800), null);
  assert.deepStrictEqual(reads, []);
  assert.deepStrictEqual(calls.map((c) => c.cmd), ['lsof', 'ps']);
});
