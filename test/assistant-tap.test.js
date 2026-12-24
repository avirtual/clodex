'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { createTicketsStore } = require('../tickets-store');
const { tapAssistant } = require('./lib/assistant-tap');
const { mkTmpRoot } = require('./lib/tmp-roots');

const ROOT = '/proj/tap';

test('assistant-tap: a ticket added in the same millisecond as the tap is baseline, not news', (t) => {
  t.mock.method(Date, 'now', () => 1700000000000);
  const store = createTicketsStore({ clodexHome: mkTmpRoot('clodex-tap-'), warn: () => {} });
  const events = [{ at: Date.now(), kind: 'add', by: 'lead' }];
  const board = [{ id: 't1', state: 'open', team: 'alpha', title: 'one', events }];
  store.save(ROOT, board);
  const tap = tapAssistant(store, ROOT, 'alpha');
  assert.deepStrictEqual(tap.kinds('t1'), []);
  events.push({ at: Date.now(), kind: 'done', by: 'hand-1' });
  store.save(ROOT, board);
  assert.deepStrictEqual(tap.kinds('t1'), ['ticket-done'], 'ENTER: the tap does announce a later event');
  tap.dispose();
});
