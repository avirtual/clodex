'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { createEngine } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');

const ASLEEP = { archivedAt: 1, asleepAt: 2, sleepReason: 'idle', wakes: 3, awokeAt: 4 };

function seat(extra) {
  const tmp = mkTmpRoot('clx-args-asleep-');
  const eng = createEngine({
    userDataPath: tmp,
    seams: { noSeed: true, registryDir: path.join(tmp, 'clodex-home') },
    log: { info() {}, warn() {}, error() {} },
  });
  const store = eng.stores.persistence;
  store.upsert({
    name: 'a', type: 'claude', cwd: '/tmp', workspaceId: 'default', class: 'assistant', io: 'stream',
    sleep: { maxAwake: 1 }, extraArgs: ['--old'], proxy: null, systemPrompt: null, systemPromptFile: null,
    appendPromptFiles: [], agents: [], denyBuiltins: [], disabledTools: [], disabledSkills: [], injectSkills: [],
    ...extra,
  });
  const creates = [];
  eng.manager.create = async (...args) => { creates.push(args[0]); return { name: args[0], io: 'stream' }; };
  return { eng, store, creates, before: structuredClone(store.get('a')) };
}

test('applySessionArgs with restart on a sleeping seat stores the patch and starts nothing', async () => {
  const { eng, store, creates, before } = seat(ASLEEP);
  const res = await eng.applySessionArgs('a', { extraArgs: ['--new'], restart: true }, 'default');
  assert.deepStrictEqual(creates, []);
  assert.deepStrictEqual(res, { ok: true, restarted: false, asleep: true });
  assert.deepStrictEqual(store.get('a'), { ...before, extraArgs: ['--new'] });
  const { archivedAt, asleepAt, sleepReason, wakes, awokeAt } = store.get('a');
  assert.deepStrictEqual({ archivedAt, asleepAt, sleepReason, wakes, awokeAt }, { archivedAt: 1, asleepAt: 2, sleepReason: 'idle', wakes: 3, awokeAt: 4 });
});

test('applySessionArgs with restart on an awake assistant seat restarts it', async () => {
  const { eng, creates } = seat({ awokeAt: 4 });
  const res = await eng.applySessionArgs('a', { extraArgs: ['--new'], restart: true }, 'default');
  assert.deepStrictEqual(creates, ['a']);
  assert.strictEqual(res.restarted, true);
});

test('applySessionArgs without restart on a sleeping seat stores the patch and starts nothing', async () => {
  const { eng, store, creates, before } = seat(ASLEEP);
  const res = await eng.applySessionArgs('a', { extraArgs: ['--new'], restart: false }, 'default');
  assert.deepStrictEqual(creates, []);
  assert.deepStrictEqual(res, { ok: true, restarted: false, asleep: true });
  assert.deepStrictEqual(store.get('a'), { ...before, extraArgs: ['--new'] });
});
