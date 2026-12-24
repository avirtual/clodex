'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { createEngine } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');

const PLAIN = 'http://proxy.example:7800';
const CREDS = 'http://user:s3cret@proxy.example:7800';

function engineWith(proxy) {
  const tmp = mkTmpRoot('clx-argsproxy-');
  const eng = createEngine({ userDataPath: tmp, seams: { noSeed: true, registryDir: path.join(tmp, 'clodex-home') }, log: { info() {}, warn() {}, error() {}, debug() {} } });
  eng.stores.persistence.upsert({ name: 'a', type: 'bash', cwd: '/tmp', workspaceId: 'default', sessionId: 's-1', extraArgs: [], proxy });
  return eng;
}

async function save(proxy, patch) {
  const eng = engineWith(proxy);
  assert.strictEqual(eng.stores.persistence.get('a').proxy, proxy, 'ENTER: stored');
  assert.deepStrictEqual(await eng.applySessionArgs('a', patch, 'default'), { ok: true, restarted: false });
  return eng.stores.persistence.get('a').proxy ?? null;
}

test('t3071: applySessionArgs — a patch with no proxy key keeps the stored proxy', async () => {
  for (const stored of [PLAIN, CREDS, false]) {
    assert.strictEqual(await save(stored, { extraArgs: ['--x'] }), stored);
  }
});

test('t3071: applySessionArgs — an explicit null resets to Default', async () => {
  for (const stored of [PLAIN, CREDS, false]) {
    assert.strictEqual(await save(stored, { extraArgs: ['--x'], proxy: null }), null);
  }
});

const CALLERS = [
  ['session:setArgs, picker on Default', { extraArgs: [], restart: false, proxy: null }, null],
  ['session:setArgs, picker Off', { extraArgs: [], restart: false, proxy: false }, false],
  ['session:setArgs, proxy argument not sent', { extraArgs: [], restart: false, proxy: undefined }, CREDS],
  ['peer dialog PATCH, redacted URL sent back', { extraArgs: [], restart: false, proxy: 'http://proxy.example:7800' }, 'http://proxy.example:7800'],
  ['peer PATCH without a proxy field', { extraArgs: [], restart: false }, CREDS],
  ['clodexctl patch session --arg', { extraArgs: ['--x'] }, CREDS],
  ['clodexctl patch session --proxy', { proxy: 'http://other.example:1' }, 'http://other.example:1'],
  ['account move (sweepAccountMove)', { extraArgs: [], proxy: CREDS, env: {}, restart: false }, CREDS],
];

test('t3071: applySessionArgs — each caller\'s patch shape', async () => {
  for (const [who, patch, want] of CALLERS) {
    assert.strictEqual(await save(CREDS, patch), want, who);
  }
});

test('t3071: applySessionArgs — a restart without a proxy key respawns on the stored proxy', async () => {
  const eng = engineWith(CREDS);
  const spawned = [];
  eng.manager.create = async (...args) => { spawned.push(args[8]); return {}; };
  const res = await eng.applySessionArgs('a', { extraArgs: [], restart: true }, 'default');
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.deepStrictEqual(spawned, [CREDS]);
});
