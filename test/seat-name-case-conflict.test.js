'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

const { registerIpcHandlers } = require('../ipc-handlers');

function harness({ live = [], saved = [] } = {}) {
  const calls = [];
  const handlers = new Map();
  const stub = () => () => {};
  const base = {
    handle: (ch, fn) => handlers.set(ch, fn),
    on: () => {},
    manager: {
      sessions: new Map(live.map((n) => [n, { name: n }])),
      create: async (...args) => { calls.push(args); return { name: args[0] }; },
    },
    persistence: {
      list: () => saved,
      get: (n) => saved.find((r) => r.name === n) || null,
      setStripLevel: () => {},
    },
    agentDefaults: {
      getStrip: () => 0,
      getDefaultDeny: () => [],
      getDefaultSkillDeny: () => [],
      getDefaultBuiltinDeny: () => [],
    },
    workspaceOfSender: () => 'ws-1',
  };
  registerIpcHandlers(new Proxy(base, { get(t, k) { return k in t ? t[k] : stub(); } }));
  return { calls, create: handlers.get('session:create') };
}

const CASE_MSG = /"Alice" differs from the existing seat "alice" only in upper and lower case — on a case-insensitive disk both would share one folder/;

test('spawnFromParams via session:create refuses a name differing only in case from a SAVED seat, naming it, and never reaches manager.create', async () => {
  const h = harness({ saved: [{ name: 'alice', archivedAt: 1 }] });
  const res = await h.create({}, 'Alice', 'claude', '/tmp');
  assert.strictEqual(res.ok, false);
  assert.match(res.error, CASE_MSG);
  assert.deepStrictEqual(h.calls, []);
});

test('session:create refuses a name differing only in case from a LIVE seat', async () => {
  const h = harness({ live: ['alice'] });
  const res = await h.create({}, 'Alice', 'claude', '/tmp');
  assert.strictEqual(res.ok, false);
  assert.match(res.error, CASE_MSG);
  assert.deepStrictEqual(h.calls, []);
});

test('session:create keeps the exact-name copy: live says already exists, saved says archived or saved', async () => {
  const live = await harness({ live: ['alice'] }).create({}, 'alice', 'claude', '/tmp');
  assert.match(live.error, /Session "alice" already exists/);
  const saved = await harness({ saved: [{ name: 'alice' }] }).create({}, 'alice', 'claude', '/tmp');
  assert.match(saved.error, /A session named "alice" is archived or saved/);
});

test('session:create of an unrelated name beside alice still spawns', async () => {
  const h = harness({ live: ['alice'], saved: [{ name: 'Bob' }] });
  const res = await h.create({}, 'alice2', 'claude', '/tmp');
  assert.strictEqual(res.ok, true);
  assert.strictEqual(h.calls.length, 1);
  assert.strictEqual(h.calls[0][0], 'alice2');
});
