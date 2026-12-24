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
  ['extraArgs', ARGS, ARGS, [], [], []],
  ['proxy', 'http://proxy.example:7800', 'http://proxy.example:7800', null, null, false, false],
  ['agents', ['reviewer'], ['reviewer'], [], [], []],
  ['denyBuiltins', ['Explore'], ['Explore'], [], [], []],
  ['disabledTools', ['WebFetch'], ['WebFetch'], [], [], []],
  ['disabledSkills', ['grok'], ['grok'], [], [], []],
  ['injectSkills', ['grok'], ['grok'], [], [], []],
  ['systemPrompt', 'be brief', 'be brief', '', null, null],
  ['systemPromptFile', 'sys.md', 'sys.md', '', null, null],
  ['appendPromptFiles', ['more.md'], ['more.md'], [], [], []],
  ['intents', ['dm'], ['dm'], [], [], null, undefined],
  ['execCommands', ['run-tests'], ['run-tests'], [], undefined, undefined],
  ['mcpServers', ['docs'], ['docs'], [], undefined, undefined],
  ['env', { FOO: 'bar' }, { FOO: 'bar' }, {}, undefined, undefined],
  ['plugins', ['notes'], ['notes'], [], [], null, undefined],
  ['effort', 'high', 'high', '', null, null],
  ['io', 'stream', 'stream', 'pty', 'pty', null, 'stream'],
  ['noWire', true, true, false, undefined, null, true],
];

for (const [field, value, absent, empty, emptyWant, nil, nilWant = emptyWant] of ROWS) {
  test(`t3107: ${field} — absent keeps the stored value, empty and null as tabled`, async () => {
    assert.deepStrictEqual(await stored(field, value, {}), absent, 'absent');
    assert.deepStrictEqual(await stored(field, value, { [field]: empty }), emptyWant, 'empty');
    assert.deepStrictEqual(await stored(field, value, { [field]: nil }), nilWant, 'null');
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
