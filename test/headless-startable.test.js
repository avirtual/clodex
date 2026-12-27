'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { hostRoots, launchHeadless } = require('./helpers/host-launch');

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
    '  waiting for the sessions to start: 2 parked deliveries, 1 due reminder',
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
