'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { registerIpcHandlers } = require('../ipc-handlers');

test('workspace:list adds running, saved and attached without touching the records', () => {
  const records = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }, { id: 'c', name: 'Gamma' }];
  const live = { a: [{}, {}] };
  const kept = { a: [{}] };
  const handlers = new Map();
  const capture = (ch, fn) => handlers.set(ch, fn);
  registerIpcHandlers({
    handle: capture, on: capture,
    workspaces: { list: () => records },
    manager: {
      listForWorkspace: (id) => live[id] || [],
      savedForWorkspace: (id) => kept[id] || [],
      windowForWorkspace: (id) => (id === 'c' ? {} : null),
    },
    log: { info() {}, error() {}, warn() {} },
  });
  assert.deepStrictEqual(handlers.get('workspace:list')({}), [
    { id: 'a', name: 'Alpha', running: 2, saved: 1, attached: false },
    { id: 'b', name: 'Beta', running: 0, saved: 0, attached: false },
    { id: 'c', name: 'Gamma', running: 0, saved: 0, attached: true },
  ]);
  assert.deepStrictEqual(records, [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }, { id: 'c', name: 'Gamma' }]);
});
