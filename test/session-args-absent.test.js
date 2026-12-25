'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { createEngine } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');

const ARGS = ['--model', 'opus', '--permission-mode', 'plan'];

function engineWith(extra) {
  const tmp = mkTmpRoot('clx-argsabsent-');
  const eng = createEngine({ userDataPath: tmp, seams: { noSeed: true, registryDir: path.join(tmp, 'clodex-home') }, log: { info() {}, warn() {}, error() {}, debug() {} } });
  eng.stores.persistence.upsert({ name: 'a', type: 'claude', cwd: '/tmp', workspaceId: 'default', sessionId: 's-1', ...extra });
  return eng;
}

async function stored(field, value, patch) {
  const eng = engineWith({ [field]: value });
  assert.deepStrictEqual(eng.stores.persistence.get('a')[field], value, `ENTER: ${field} stored`);
  assert.deepStrictEqual(await eng.applySessionArgs('a', patch, 'default'), { ok: true, restarted: false });
  return eng.stores.persistence.get('a')[field];
}

const ROWS = [
  ['extraArgs', ARGS, [], [], []],
  ['proxy', 'http://proxy.example:7800', false, false, null],
  ['agents', ['reviewer'], [], [], []],
  ['denyBuiltins', ['Explore'], [], [], []],
  ['disabledTools', ['WebFetch'], [], [], []],
  ['disabledSkills', ['grok'], [], [], []],
  ['injectSkills', ['grok'], [], [], []],
  ['systemPrompt', 'be brief', '', null, null],
  ['systemPromptFile', 'sys.md', '', null, null],
  ['appendPromptFiles', ['more.md'], [], [], []],
  ['intents', ['dm'], [], [], undefined],
  ['execCommands', ['run-tests'], [], undefined, undefined],
  ['mcpServers', ['docs'], [], undefined, undefined],
  ['env', { FOO: 'bar' }, {}, undefined, undefined],
  ['plugins', ['notes'], [], [], undefined],
  ['effort', 'high', '', null, null],
  ['io', 'stream', 'pty', 'pty', 'stream'],
  ['noWire', true, false, undefined, true],
];

for (const [field, value, empty, emptyWant, nullWant] of ROWS) {
  test(`t3107: ${field} — absent keeps the stored value, empty and null as tabled`, async () => {
    assert.deepStrictEqual(await stored(field, value, {}), value, 'absent');
    assert.deepStrictEqual(await stored(field, value, { [field]: empty }), emptyWant, 'empty');
    assert.deepStrictEqual(await stored(field, value, { [field]: null }), nullWant, 'null');
  });
}

test('t3107: a {restart:true} patch respawns with the stored launch arguments', async () => {
  const eng = engineWith({ extraArgs: ARGS });
  const spawned = [];
  eng.manager.create = async (...args) => { spawned.push(args[3]); return {}; };
  const res = await eng.applySessionArgs('a', { restart: true }, 'default');
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.deepStrictEqual(spawned, [ARGS]);
  assert.deepStrictEqual(eng.stores.persistence.get('a').extraArgs, ARGS);
});

test('t3107: the dialog\'s full save writes the launch arguments it sends', async () => {
  const sent = ['--model', 'sonnet'];
  assert.deepStrictEqual(await stored('extraArgs', ARGS, {
    extraArgs: sent, restart: false, proxy: null, agents: [], denyBuiltins: [], disabledTools: [], disabledSkills: [],
    injectSkills: [], systemPromptFile: null, appendPromptFiles: [], env: {},
  }), sent);
});
