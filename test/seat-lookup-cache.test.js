'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { initStores } = require('../stores');
const { createEngine } = require('./lib/engine-isolation');
const { registerIpcHandlers } = require('../ipc-handlers');
const { mkTmpRoot } = require('./lib/tmp-roots');

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const quiet = { info() {}, warn() {}, error() {}, debug() {} };

function mkStore(t, records) {
  const userData = mkTmpRoot('seat-lookup-ud-');
  const registryDir = mkTmpRoot('seat-lookup-reg-');
  t.after(() => { for (const d of [userData, registryDir]) fs.rmSync(d, { recursive: true, force: true }); });
  const file = path.join(userData, 'sessions.json');
  fs.writeFileSync(file, JSON.stringify(records));
  const none = path.join(registryDir, '__none__');
  const { persistence } = initStores(userData, {
    log: quiet, registryDir, resourcesDir: none, skillsResourcesDir: none, envDefaultsFile: `${none}.json`,
  });
  persistence.list();
  return { persistence, file };
}

function countReads(t, match) {
  const real = fs.readFileSync;
  const seen = [];
  const m = t.mock.method(fs, 'readFileSync', function read(p, ...rest) {
    if (typeof p === 'string' && match(p)) seen.push(p);
    return real.call(this, p, ...rest);
  });
  return { seen, stop: () => m.mock.restore() };
}

const REC = () => ({
  name: 's', type: 'claude', cwd: '/w', workspaceId: 'default', createdAt: 1, sessionId: 'id0', label: 'L',
});

const WRITERS = [
  ['upsert', [{ name: 's', cwd: '/w2' }], 'cwd', '/w2'],
  ['setSessionId', ['s', 'id1'], 'sessionId', 'id1'],
  ['clearSessionId', ['s'], 'sessionId', null],
  ['setHoldUntil', ['s', 5], 'holdUntil', 5],
  ['setKeepWarmAlways', ['s', true], 'keepWarmAlways', true],
  ['setKeepRunning', ['s', true], 'keepRunning', true],
  ['setLabel', ['s', 'M'], 'label', 'M'],
  ['setWorktree', ['s', { path: '/t' }], 'worktree', { path: '/t' }],
  ['setArchived', ['s', true, 'idle'], 'archiveCause', 'idle'],
  ['setExited', ['s', { exitCode: 3 }], 'exitCode', 3],
  ['setExtraArgs', ['s', ['--a']], 'extraArgs', ['--a']],
  ['setIo', ['s', 'stream'], 'io', 'stream'],
  ['setNoWire', ['s', true], 'noWire', true],
  ['setEffort', ['s', 'low'], 'effort', 'low'],
  ['setProxy', ['s', 'p'], 'proxy', 'p'],
  ['setSystemPrompt', ['s', 'b'], 'systemPrompt', 'b'],
  ['setPromptRefs', ['s', 'f', []], 'systemPromptFile', 'f'],
  ['setAgents', ['s', ['a'], []], 'agents', ['a']],
  ['setDisabledTools', ['s', ['T']], 'disabledTools', ['T']],
  ['setDisabledSkills', ['s', ['k']], 'disabledSkills', ['k']],
  ['setInjectSkills', ['s', ['k']], 'injectSkills', ['k']],
  ['setIntents', ['s', ['dm']], 'intents', ['dm']],
  ['setGrantable', ['s', { flags: ['x'] }], 'grantable', { execCommands: [], intents: [], flags: ['x'] }],
  ['setPluginGrants', ['s', ['p:c']], 'pluginGrants', ['p:c']],
  ['setPlugins', ['s', []], 'plugins', []],
  ['setCwd', ['s', '/w3'], 'cwd', '/w3'],
  ['setExecCommands', ['s', ['e']], 'execCommands', ['e']],
  ['setTeamExecGrants', ['s', [{ id: 'e', team: 't', by: 'l', at: 1, gen: 1 }]], 'teamExecGrants', [{ id: 'e', team: 't', by: 'l', at: 1, gen: 1 }]],
  ['setMcpServers', ['s', ['m']], 'mcpServers', ['m']],
  ['setEnv', ['s', { K: 'v' }], 'env', { K: 'v' }],
  ['setStripLevel', ['s', 2], 'stripLevel', 2],
  ['setAutoCompact', ['s', false], 'autoCompact', false],
  ['setIdleClear', ['s', { afterMs: 3_600_000 }], 'idleClear', { afterMs: 3_600_000 }],
  ['markDigested', ['s', 'id0'], 'digested', ['id0']],
  ['_save', [[{ ...REC(), label: 'raw' }]], 'label', 'raw'],
];
const WRITERS_ELSEWHERE = ['remove', 'rename', 'setRosterSent', 'setVoice', '_load'];

test('the writer table names every persistence method that saves the sessions file', (t) => {
  const { persistence } = mkStore(t, [REC()]);
  const saving = Object.keys(persistence).filter((k) => k === '_save' || /\bthis\._save\(/.test(String(persistence[k])));
  assert.deepStrictEqual([...saving].sort(), [...WRITERS.map((w) => w[0]), ...WRITERS_ELSEWHERE].sort());
});

function freezeStat(t, file) {
  const real = fs.statSync;
  const held = real(file, { bigint: true });
  t.mock.method(fs, 'statSync', function stat(p, ...rest) { return p === file ? held : real.call(this, p, ...rest); });
}

for (const [method, args, key, want] of WRITERS) {
  test(`a write through ${method} is seen by the next lookup even when the file's stat looks unchanged`, (t) => {
    const { persistence, file } = mkStore(t, [REC()]);
    freezeStat(t, file);
    assert.notDeepStrictEqual(persistence.get('s')[key], want, 'ENTER: the cache is warm with the old value');
    persistence[method](...args);
    assert.deepStrictEqual(persistence.get('s')[key], want);
    assert.deepStrictEqual(persistence.records()('s')[key], want);
  });
}

test('remove, rename, setRosterSent and setVoice are seen by the next lookup even when the file\'s stat looks unchanged', (t) => {
  const { persistence, file } = mkStore(t, [REC()]);
  freezeStat(t, file);
  assert.strictEqual(persistence.get('s').voice, undefined, 'ENTER: warm');
  assert.strictEqual(persistence.setVoice('s', 'off'), true);
  assert.strictEqual(persistence.get('s').voice, 'off');
  persistence.setRosterSent('s');
  assert.strictEqual(typeof persistence.get('s').rosterSentAt, 'number');
  persistence.rename('s', 'r');
  assert.strictEqual(persistence.get('s'), null);
  assert.strictEqual(persistence.get('r').cwd, '/w');
  persistence.remove('r');
  assert.strictEqual(persistence.get('r'), null);
  assert.strictEqual(persistence.records()('r'), null);
});

test('lookups read the file once, and a change made outside the store is seen', (t) => {
  const { persistence, file } = mkStore(t, [REC()]);
  const reads = countReads(t, (p) => p === file);
  for (let i = 0; i < 50; i++) assert.strictEqual(persistence.get('s').label, 'L');
  assert.strictEqual(reads.seen.length, 1);
  fs.writeFileSync(file, JSON.stringify([{ ...REC(), label: 'edited by hand' }]));
  assert.strictEqual(persistence.get('s').label, 'edited by hand');
  assert.strictEqual(persistence.records()('s').label, 'edited by hand');
  assert.strictEqual(reads.seen.length, 2);
  fs.unlinkSync(file);
  assert.strictEqual(persistence.get('s'), null, 'a deleted file is an empty store, not the cached one');
});

test('a file that turns unreadable answers no record, and answers again once readable', { skip: isRoot && 'root reads a 000 file' }, (t) => {
  const { persistence, file } = mkStore(t, [REC()]);
  t.mock.method(console, 'error', () => {});
  assert.strictEqual(persistence.get('s').label, 'L', 'ENTER: warm');
  fs.chmodSync(file, 0o000);
  assert.strictEqual(persistence.get('s'), null);
  assert.strictEqual(persistence._unreadable, true);
  fs.chmodSync(file, 0o600);
  assert.strictEqual(persistence.get('s').label, 'L');
  assert.strictEqual(persistence._unreadable, false);
});

test('changing a returned record does not change the next lookup', (t) => {
  const { persistence } = mkStore(t, [{ ...REC(), env: { K: 'v' }, intents: ['dm'] }]);
  const want = { ...REC(), env: { K: 'v' }, intents: ['dm'] };
  const frozen = persistence.records()('s');
  const got = persistence.get('s');
  got.label = 'mine';
  got.env.K = 'mine';
  got.intents.push('mine');
  assert.deepStrictEqual(persistence.get('s'), want);
  assert.throws(() => { frozen.label = 'mine'; }, TypeError);
  assert.throws(() => { frozen.env.K = 'mine'; }, TypeError);
  assert.throws(() => { frozen.intents.push('mine'); }, TypeError);
  assert.deepStrictEqual(persistence.records()('s'), want);
});

test('the first of two records with one name wins, as a scan of the file did', (t) => {
  const { persistence } = mkStore(t, [{ ...REC(), label: 'first' }, { ...REC(), label: 'second' }]);
  assert.strictEqual(persistence.get('s').label, 'first');
  assert.strictEqual(persistence.get('missing'), null);
});

function mkHost(t, n) {
  const tmp = mkTmpRoot('seat-lookup-eng-');
  const userDataPath = path.join(tmp, 'ud');
  const registryDir = path.join(tmp, 'home');
  const rootA = path.join(tmp, 'proj-a');
  const rootB = path.join(tmp, 'proj-b');
  const elsewhere = path.join(tmp, 'elsewhere');
  for (const d of [userDataPath, rootA, rootB, elsewhere]) fs.mkdirSync(d, { recursive: true });
  const records = [];
  const rows = [];
  const want = {};
  for (let i = 0; i < n; i++) {
    const kind = i % 5;
    const name = `seat-${i}`;
    const claimed = kind < 3;
    records.push({
      name, type: 'claude', cwd: claimed ? elsewhere : (kind === 3 ? rootB : elsewhere),
      workspaceId: 'default', createdAt: i + 1, ...(kind === 1 ? { archivedAt: 9 } : {}),
    });
    if (claimed) rows.push({ seat: name, role: 'hand', gen: i + 1, since: 1, by: 'test' });
    want[name] = claimed ? 'alpha' : (kind === 3 ? 'beta' : null);
  }
  rows.push({ seat: 'gone', role: 'hand', gen: 1, since: 1, by: 'test' });
  fs.writeFileSync(path.join(userDataPath, 'sessions.json'), JSON.stringify(records));
  const team = (name, root, seats) => {
    const dir = path.join(registryDir, 'teams', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify({
      version: 3, lead: `${name}-lead`, root, roles: { lead: { brief: 'l' }, hand: { brief: 'h' } },
    }));
    fs.writeFileSync(path.join(dir, 'roster.json'), JSON.stringify({ version: 1, seats }));
  };
  team('alpha', rootA, rows);
  team('beta', rootB, []);
  const engine = createEngine({ userDataPath, seams: { noSeed: true, registryDir }, log: quiet });
  t.after(() => { try { engine.shutdown(); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); });
  const handlers = new Map();
  registerIpcHandlers({
    ...engine, ...engine.stores,
    handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => handlers.set(ch, fn),
    fs, path, log: quiet, workspaceOfSender: () => 'default',
  });
  const label = (p) => path.relative(tmp, p);
  const reads = (tt) => {
    const r = countReads(tt, (p) => p.startsWith(tmp) && /^(ud\/sessions\.json|home\/teams\/)/.test(label(p)));
    return { files: () => r.seen.map(label).sort(), stop: r.stop };
  };
  return { engine, want, reads, n, meta: () => handlers.get('sidebar:meta')({}, { includePr: false }), registryDir };
}

for (const n of [50, 500]) {
  test(`sidebar:meta over ${n} records reads the sessions file twice cold and once warm, and each team's two files once`, async (t) => {
    const h = mkHost(t, n);
    h.engine.stores.persistence.setLabel('seat-0', 'cools the cache');
    const cold = h.reads(t);
    const first = await h.meta();
    cold.stop();
    assert.strictEqual(first.ok, true);
    assert.deepStrictEqual(Object.fromEntries(Object.entries(first.meta).map(([k, v]) => [k, v.team])), h.want);
    const teams = ['home/teams/alpha/roster.json', 'home/teams/alpha/team.json', 'home/teams/beta/roster.json', 'home/teams/beta/team.json'];
    assert.deepStrictEqual(cold.files(), [...teams, 'ud/sessions.json', 'ud/sessions.json']);
    const warm = h.reads(t);
    await h.meta();
    warm.stop();
    assert.deepStrictEqual(warm.files(), [...teams, 'ud/sessions.json']);
  });

  test(`a watchdog sweep's roster prune over ${n} records reads the sessions file at most once, and each team's two files once`, async (t) => {
    const h = mkHost(t, n);
    const { createTeamManifest } = require('../team-manifest');
    const tm = createTeamManifest({ fs, clodexHome: h.registryDir });
    const { persistence } = h.engine.stores;
    tm.setSeatLookup({ record: (s) => persistence.records()(s), batch: () => persistence.records(), live: () => false });
    persistence.setLabel('seat-0', 'cools the cache');
    const cold = h.reads(t);
    assert.deepStrictEqual(await tm.pruneStaleRows(), []);
    cold.stop();
    assert.deepStrictEqual(cold.files(), ['home/teams/alpha/roster.json', 'home/teams/alpha/team.json', 'home/teams/beta/roster.json', 'home/teams/beta/team.json', 'ud/sessions.json']);
    const stats = await statsDuring(t, async () => {
      assert.deepStrictEqual(await tm.pruneStaleRows(), [{ team: 'alpha', seat: 'gone' }]);
    });
    assert.strictEqual(stats, 1);
  });
}

async function statsDuring(t, fn) {
  const real = fs.statSync;
  let stats = 0;
  const m = t.mock.method(fs, 'statSync', function stat(p, ...rest) {
    if (typeof p === 'string' && p.endsWith('sessions.json')) stats++;
    return real.call(this, p, ...rest);
  });
  await fn();
  m.mock.restore();
  return stats;
}

test('one sidebar:meta request stats the sessions file once, not once per record', async (t) => {
  const h = mkHost(t, 500);
  await h.meta();
  assert.strictEqual(await statsDuring(t, h.meta), 1);
});
