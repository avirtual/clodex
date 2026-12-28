'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { hostRoots, launchHeadless } = require('./helpers/host-launch');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { initStores } = require('../stores');
const { printStartable } = require('../headless-startable');

const DEAD_CLAIM = path.join('.claims', `b1.draining.hook.${2 ** 30}`);

function fixture() {
  const { root, folders } = hostRoots('startable-host-');
  const F = folders();
  const data = (name, value) => fs.writeFileSync(path.join(F.data, name), typeof value === 'string' ? value : JSON.stringify(value));
  data('workspaces.json', [{ id: 'default', name: 'Workspace' }, { id: 'b', name: 'B "x"' }, { id: 'attic', name: 'Attic' }]);
  data('sessions.json', [
    { name: 'unplaced', type: 'claude' },
    { name: 'b1', type: 'claude', workspaceId: 'b' },
    { name: 'b2', type: 'bash', workspaceId: 'b' },
    { name: 'b3', type: 'claude', workspaceId: 'b', archivedAt: 1 },
    { name: 'b4', type: 'claude', workspaceId: 'b', exitedAt: 1 },
    { name: 'b5', workspaceId: 'b' },
    { name: 'old', type: 'claude', workspaceId: 'attic', archivedAt: 1 },
    { name: 'lost', type: 'claude', workspaceId: 'nowhere' },
  ]);
  data('reminders.json', [
    { id: 'r1', agent: 'b1', kind: 'in', spec: 'in 5m', body: 'x', nextFireAt: 5 },
    { id: 'r2', agent: 'b1', kind: 'every', spec: 'every 5m', body: 'x', nextFireAt: 32503680000000 },
    { id: 'r3', agent: 'b1', kind: 'oncompact', spec: 'on compact', body: 'x', nextFireAt: null },
    { id: 'r4', agent: 'b3', kind: 'in', spec: 'in 5m', body: 'x', nextFireAt: 5 },
  ]);
  const park = (dir, file) => {
    fs.mkdirSync(path.join(F.home, 'pending', dir), { recursive: true });
    fs.writeFileSync(path.join(F.home, 'pending', dir, file), JSON.stringify({ text: 'hello' }));
  };
  park('b1', '1.000000001.json');
  park('b1', '1.000000002.json');
  park('b3', '1.000000003.json');
  park(DEAD_CLAIM, '1.000000004.json');
  return { root, F, data };
}

function snapshot(dir) {
  return fs.readdirSync(dir, { recursive: true }).sort().map((name) => {
    const st = fs.statSync(path.join(dir, name), { bigint: true });
    return [name, String(st.size), String(st.mtimeNs)];
  });
}

test('--startable lists what a start would bring up and changes no file', async (t) => {
  const { root, F } = fixture();
  const before = [snapshot(F.data), snapshot(F.home)];
  assert.ok(before[1].some(([name]) => name.endsWith(DEAD_CLAIM)), 'ENTER: a dead claim lies in the pending store');
  const ask = async (extra) => {
    const r = await launchHeadless(t, root, { ...F, extra, args: ['--startable'] }).exited;
    assert.deepStrictEqual([r.code, r.stderr], [0, '']);
    return r.stdout.split('\n');
  };
  assert.deepStrictEqual(await ask({}), [
    `data folder: ${F.data}`,
    'rule: CLODEX_WORKSPACES is unset or empty: default first, then every workspace with a session to start',
    'workspace default "Workspace": 1 session to start',
    '  unplaced (claude)',
    '  staying down: 0 archived, 0 exited, 0 with no type',
    '  waiting for the sessions to start: 0 parked deliveries, 0 due reminders',
    'workspace b "B \\"x\\"": 2 sessions to start',
    '  b1 (claude)',
    '  b2 (bash)',
    '  staying down: 1 archived, 1 exited, 1 with no type',
    '  waiting for the sessions to start: 3 parked deliveries, 1 due reminder',
    'workspace attic is not started: 1 session (none of them would start)',
    'workspace nowhere is not started: 1 session (it has no workspace record)',
    '',
  ]);
  const only = await ask({ CLODEX_WORKSPACES: 'default' });
  assert.strictEqual(only[1], 'rule: CLODEX_WORKSPACES is set: exactly default');
  assert.ok(only.includes('workspace b is not started: 5 sessions (CLODEX_WORKSPACES does not name it)'), only.join('\n'));
  assert.deepStrictEqual([snapshot(F.data), snapshot(F.home)], before);
});

test('--startable with a store that cannot be read: one line, exit 1, the file stays where it is', async (t) => {
  const { root, F, data } = fixture();
  data('sessions.json', '[{');
  const before = snapshot(F.data);
  const r = await launchHeadless(t, root, { ...F, args: ['--startable'] }).exited;
  assert.deepStrictEqual([r.code, r.stdout, r.stderr], [1, '', `clodex: ${path.join(F.data, 'sessions.json')} could not be parsed\n`]);
  assert.deepStrictEqual(snapshot(F.data), before);
});

const BACKUP_AT = new Date('2026-03-04T05:06:07.000Z');
const LOST = 'session list: sessions.json is missing after damage and the backup cannot be used; nothing would be restored';
const RESTORES = `session list: sessions.json is missing after damage; a start restores the backup written ${BACKUP_AT.toISOString()}`;

function damaged({ copyDay, backup }) {
  const data = mkTmpRoot('startable-damaged-');
  const home = mkTmpRoot('startable-damaged-home-');
  fs.writeFileSync(path.join(data, 'workspaces.json'), JSON.stringify([{ id: 'default', name: 'Workspace' }]));
  fs.writeFileSync(path.join(data, `sessions.json.corrupt-2026-03-${copyDay}T00-00-00-000Z`), '[{');
  fs.writeFileSync(path.join(data, 'sessions.json.bak'), backup);
  fs.utimesSync(path.join(data, 'sessions.json.bak'), BACKUP_AT, BACKUP_AT);
  return { data, home };
}

const bytes = (dir) => fs.readdirSync(dir).sort().map((name) => [name, fs.readFileSync(path.join(dir, name), 'base64')]);

function listed({ data, home }) {
  const lines = [];
  const complaints = [];
  const code = printStartable({ value: '', userDataPath: data, home, say: (l) => lines.push(l), complain: (l) => complaints.push(l) });
  assert.deepStrictEqual([code, complaints], [0, []]);
  const names = lines.map((l) => /^  (\S+) \(\w+\)$/.exec(l)).filter(Boolean).map((m) => m[1]);
  return { lines, names, notes: lines.filter((l) => l.startsWith('session list:')) };
}

const GOOD = JSON.stringify([{ name: 'kept1', type: 'claude' }, null, { name: 'kept2', type: 'bash' }]);

test('--startable on a list moved aside after its backup shows what the store then restores, and writes nothing', () => {
  const folder = damaged({ copyDay: '05', backup: GOOD });
  const before = bytes(folder.data);
  const got = listed(folder);
  assert.deepStrictEqual(bytes(folder.data), before);
  assert.strictEqual(got.lines[1], RESTORES);
  assert.deepStrictEqual(got.names, ['kept1', 'kept2']);
  const stores = initStores(folder.data, { log: { info() {}, warn() {}, error() {} }, registryDir: folder.home, resourcesDir: path.join(folder.home, 'none'), skillsResourcesDir: path.join(folder.home, 'none'), envDefaultsFile: path.join(folder.home, 'none.json') });
  assert.deepStrictEqual(stores.persistence._load().map((e) => e.name), got.names);
});

test('--startable with a moved-aside copy older than the backup lists nothing and adds no line', () => {
  const got = listed(damaged({ copyDay: '03', backup: GOOD }));
  assert.deepStrictEqual([got.notes, got.names], [[], []]);
});

test('--startable with a backup that cannot be used says so and lists an empty list', () => {
  for (const backup of ['[{', '{"name":"kept1"}', '[1]']) {
    const folder = damaged({ copyDay: '05', backup });
    const before = bytes(folder.data);
    const got = listed(folder);
    assert.deepStrictEqual([got.notes, got.names], [[LOST], []], backup);
    assert.deepStrictEqual(bytes(folder.data), before);
  }
});

test('--startable with a moved-aside copy and no backup lists nothing and adds no line', () => {
  const folder = damaged({ copyDay: '05', backup: GOOD });
  fs.unlinkSync(path.join(folder.data, 'sessions.json.bak'));
  const got = listed(folder);
  assert.deepStrictEqual([got.notes, got.names], [[], []]);
});

test('--startable with a backup that cannot be checked: one line, exit 1, no file changed', (t) => {
  const folder = damaged({ copyDay: '05', backup: GOOD });
  const before = bytes(folder.data);
  const { statSync } = fs;
  t.mock.method(fs, 'statSync', (file, ...rest) => {
    if (file === path.join(folder.data, 'sessions.json.bak')) throw Object.assign(new Error('made up'), { code: 'EIO' });
    return statSync(file, ...rest);
  });
  const lines = [];
  const complaints = [];
  const code = printStartable({ value: '', userDataPath: folder.data, home: folder.home, say: (l) => lines.push(l), complain: (l) => complaints.push(l) });
  assert.deepStrictEqual([code, lines, complaints], [1, [], ['clodex: sessions.json is missing and its folder or backup could not be checked (EIO)']]);
  assert.deepStrictEqual(bytes(folder.data), before);
});
