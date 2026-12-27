'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { workspacesToStart, startFateOf } = require('../startable-workspaces');
const { restoreSessionsForWorkspace } = require('../session-restore');
const { initStores } = require('../stores');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { bootRestore } = require('./lib/headless-boot');

const WORKSPACES = [{ id: 'c', name: 'C' }, { id: 'default', name: 'Workspace' }, { id: 'attic', name: 'Attic' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C again' }, { id: 'empty', name: 'Empty' }];
const RECORDS = [
  { name: 'b1', type: 'claude', workspaceId: 'b' },
  { name: 'c1', type: 'bash', workspaceId: 'c' },
  { name: 'c2', type: 'bash', workspaceId: 'c' },
  { name: 'old', type: 'claude', workspaceId: 'attic', archivedAt: 5 },
  { name: 'gone', type: 'claude', workspaceId: 'attic', exitedAt: 6 },
  { name: 'draft', workspaceId: 'attic' },
  { name: 'lost1', type: 'bash', workspaceId: 'nowhere' },
  { name: 'lost2', type: 'bash', workspaceId: 'nowhere', archivedAt: 7 },
];

test('the workspaces a node starts: discovered only when the value is absent or empty, else the exact list', () => {
  const orphan = [{ id: 'nowhere', sessions: 2 }];
  const rows = [
    ['absent', undefined, ['default', 'c', 'b'], 'discovered', orphan],
    ['empty', '', ['default', 'c', 'b'], 'discovered', orphan],
    ['blanks', '   ', [], 'configured', []],
    ['a comma', ',', [], 'configured', []],
    ['default', 'default', ['default'], 'configured', []],
    ['another one', 'b', ['b'], 'configured', []],
    ['a repeated id', 'a,a, b', ['a', 'b'], 'configured', []],
  ];
  for (const [label, value, ids, source, skipped] of rows) {
    assert.deepStrictEqual(workspacesToStart({ value, records: RECORDS, workspaces: WORKSPACES, defaultId: 'default' }), { ids, source, skipped }, label);
  }
});

test('the workspaces a node starts: only archived sessions, no records at all, and a session without a workspace', () => {
  const at = (records, workspaces) => workspacesToStart({ value: undefined, records, workspaces, defaultId: 'default' });
  assert.deepStrictEqual(at([{ name: 'old', type: 'bash', workspaceId: 'attic', archivedAt: 5 }], [{ id: 'attic' }]), { ids: ['default'], source: 'discovered', skipped: [] });
  assert.deepStrictEqual(at([], []), { ids: ['default'], source: 'discovered', skipped: [] });
  assert.deepStrictEqual(at([{ name: 'x', type: 'bash' }], []), { ids: ['default'], source: 'discovered', skipped: [] });
});

const SAVED = [
  { name: 'agent', type: 'claude', cwd: '/w', workspaceId: 'default', createdAt: 1 },
  { name: 'unplaced', type: 'bash', cwd: '/w' },
  { name: 'archived', type: 'claude', cwd: '/w', workspaceId: 'default', archivedAt: 2 },
  { name: 'broken', type: 'claude', cwd: '/w', workspaceId: 'b' },
  { name: 'shell', type: 'bash', cwd: '/w', workspaceId: 'b' },
  { name: 'exited', type: 'claude', cwd: '/w', workspaceId: 'b', exitedAt: 3, exitCode: 0 },
  { name: 'untyped', cwd: '/w', workspaceId: 'b' },
  { name: 'asleep', type: 'claude', cwd: '/w', workspaceId: 'b', class: 'assistant', archivedAt: 4, asleepAt: 4 },
  { name: 'last', type: 'codex', cwd: '/w', workspaceId: 'c' },
  { name: 'orphan', type: 'bash', cwd: '/w', workspaceId: 'nowhere' },
];
const PLACES = [{ id: 'default', name: 'Workspace' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];

function savedNode() {
  const dir = mkTmpRoot('startable-');
  const file = (name) => path.join(dir, name);
  fs.writeFileSync(file('sessions.json'), JSON.stringify(SAVED));
  fs.writeFileSync(file('workspaces.json'), JSON.stringify(PLACES));
  const stores = initStores(dir, { log: console, registryDir: mkTmpRoot('startable-home-') });
  return { stores, read: (name) => JSON.parse(fs.readFileSync(file(name), 'utf8')) };
}

function start(stores, { unreadable = null } = {}) {
  const created = [];
  const restored = {};
  const manager = {
    sessions: new Map(),
    async create(name, type, cwd, extraArgs, sessionId, workspaceId) {
      created.push([name, workspaceId]);
      if (name === 'broken') throw new Error('no such program');
      manager.sessions.set(name, {});
    },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 0,
    teamNameFor: () => null,
  };
  const engine = {
    stores,
    async restoreSessionsForWorkspace(workspaceId) {
      if (workspaceId === unreadable) throw new Error('unreadable');
      restored[workspaceId] = await restoreSessionsForWorkspace({
        workspaceId, persistence: stores.persistence, manager,
        proxyPoller: { snapshot: () => null }, maybeCompactBeforeResume: async () => {}, readCtxFor: () => ({}),
        log: { info() {}, warn() {}, error() {} },
      });
      return restored[workspaceId];
    },
  };
  return { engine, created, restored };
}

test('a restore starts a saved session exactly when the predicate says so, and a failed one stops nothing after it', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { stores, read } = savedNode();
  const run = start(stores);
  const boot = await bootRestore({ engine: run.engine });
  const rowOf = (ws, name) => run.restored[ws].find((r) => r.name === name);
  assert.strictEqual(rowOf('default', 'archived').archived, true, 'ENTER: the archived session was read');
  assert.strictEqual(rowOf('b', 'exited').exited, true, 'ENTER: the exited session was read');
  assert.strictEqual(rowOf('b', 'asleep').asleepAt, 4, 'ENTER: the asleep assistant was read');
  assert.ok(stores.persistence.listForWorkspace('b').some((r) => r.name === 'untyped'), 'ENTER: the session without a type was read');

  assert.deepStrictEqual(run.created, [['agent', 'default'], ['unplaced', 'default'], ['broken', 'b'], ['shell', 'b'], ['last', 'c']]);
  assert.deepStrictEqual(SAVED.filter((r) => r.workspaceId !== 'nowhere' && startFateOf(r) === 'start').map((r) => r.name), ['agent', 'unplaced', 'broken', 'shell', 'last']);
  assert.strictEqual(rowOf('b', 'broken').failed, true);
  assert.deepStrictEqual(read('sessions.json').map((r) => r.name), SAVED.map((r) => r.name));
  assert.deepStrictEqual(read('workspaces.json'), PLACES, 'the start gives an orphan id no workspace record');
  assert.deepStrictEqual(boot.lines, [
    'info CLODEX_WORKSPACES is unset or empty, workspaces to restore: default (2 sessions), b (2 sessions), c (1 session)',
    'warn not restored, no workspace record: nowhere (1 session)',
    'info restored workspace default: 3 entries',
    'info restored workspace b: 4 entries, 1 failed',
    'info restored workspace c: 1 entry',
  ]);
  assert.deepStrictEqual(boot.rows, [
    { workspace: 'default', restored: 2, failed: 0 },
    { workspace: 'b', restored: 1, failed: 1 },
    { workspace: 'c', restored: 1, failed: 0 },
  ]);
});

test('a workspace whose restore throws does not stop the next one', async () => {
  const run = start(savedNode().stores, { unreadable: 'b' });
  const boot = await bootRestore({ engine: run.engine });
  assert.deepStrictEqual(run.created, [['agent', 'default'], ['unplaced', 'default'], ['last', 'c']]);
  assert.ok(boot.lines.includes('error restore b failed: unreadable'), boot.lines.join('\n'));
  assert.deepStrictEqual(boot.rows, [
    { workspace: 'default', restored: 2, failed: 0 },
    { workspace: 'b', restored: 0, failed: 0, error: 'restore failed' },
    { workspace: 'c', restored: 1, failed: 0 },
  ]);
});

test('two starts over the same store start the same sessions once each', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { stores } = savedNode();
  for (const label of ['first start', 'second start']) {
    const run = start(stores);
    await bootRestore({ engine: run.engine });
    assert.deepStrictEqual(run.created.map(([name]) => name), ['agent', 'unplaced', 'broken', 'shell', 'last'], label);
  }
});

test('a set CLODEX_WORKSPACES starts exactly what it names; one that names nothing warns; a failed setup starts nothing', async () => {
  const at = async (env) => {
    const run = start(savedNode().stores);
    const boot = await bootRestore({ engine: run.engine, env });
    return { created: run.created.map(([name]) => name), lines: boot.lines, rows: boot.rows };
  };
  assert.deepStrictEqual(await at({ CLODEX_WORKSPACES: 'c' }), {
    created: ['last'], lines: ['info restored workspace c: 1 entry'], rows: [{ workspace: 'c', restored: 1, failed: 0 }],
  });
  assert.deepStrictEqual(await at({ CLODEX_WORKSPACES: ' , ' }), {
    created: [], lines: ['warn CLODEX_WORKSPACES is set but names no workspace: no session is restored'], rows: [],
  });
  const setup = await at({ CLODEX_SETUP_FAILED: '1' });
  assert.deepStrictEqual(setup.created, []);
  assert.deepStrictEqual(setup.rows.map((r) => [r.workspace, r.error]), [['default', 'setup failed'], ['b', 'setup failed'], ['c', 'setup failed']]);
});

test('a session store that throws still restores the default workspace', async () => {
  const restored = [];
  const engine = {
    stores: { persistence: { list() { throw new Error('bad row'); } }, workspaces: { recorded: () => [] } },
    restoreSessionsForWorkspace: async (ws) => { restored.push(ws); return []; },
  };
  const boot = await bootRestore({ engine });
  assert.deepStrictEqual(restored, ['default']);
  assert.strictEqual(boot.lines[0], 'error saved sessions could not be read for the restore list: bad row');
});

test('an unreadable workspaces.json is reported as unreadable, never as missing workspace records; default is restored', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { stores } = savedNode();
  const read = fs.readFileSync;
  let refused = 0;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (path.basename(String(file)) !== 'workspaces.json') return read(file, ...rest);
    refused += 1;
    throw Object.assign(new Error('refused'), { code: 'EACCES' });
  });
  const run = start(stores);
  const boot = await bootRestore({ engine: run.engine });
  assert.ok(refused > 0, 'ENTER: the store was read and refused');
  assert.deepStrictEqual(run.created, [['agent', 'default'], ['unplaced', 'default']]);
  assert.strictEqual(boot.lines[0], 'error saved sessions could not be read for the restore list: workspaces.json could not be read');
  assert.strictEqual(boot.lines[1], 'info CLODEX_WORKSPACES is unset or empty, workspaces to restore: default (2 sessions)');
  assert.deepStrictEqual(boot.lines.filter((l) => l.includes('no workspace record')), []);
  assert.deepStrictEqual(boot.rows, [{ workspace: 'default', restored: 2, failed: 0 }]);
});

test('a missing workspaces.json is an empty record list, not an error', async (t) => {
  t.mock.method(console, 'error', () => {});
  const dir = mkTmpRoot('startable-first-');
  const stores = initStores(dir, { log: console, registryDir: mkTmpRoot('startable-home-') });
  assert.deepStrictEqual(stores.workspaces.recorded(), []);
  const boot = await bootRestore({ engine: start(stores).engine });
  assert.strictEqual(boot.lines[0], 'info CLODEX_WORKSPACES is unset or empty, workspaces to restore: default (0 sessions)');
});

test('both compose files pass an unset CLODEX_WORKSPACES on as empty', () => {
  const lines = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').split('\n').filter((l) => l.includes('CLODEX_WORKSPACES:'));
  assert.deepStrictEqual(lines('docker/web/compose.yaml'), ['      CLODEX_WORKSPACES: "${CLODEX_WORKSPACES:-}"']);
  assert.deepStrictEqual(lines('sandbox.js'), ["  L.push('      CLODEX_WORKSPACES: \"${CLODEX_WORKSPACES:-}\"');"]);
});
